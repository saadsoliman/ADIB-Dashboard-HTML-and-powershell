param(
    [ValidateRange(1, 365)]
    [int]$LookbackDays = 90,
    [ValidateRange(5, 3600)]
    [int]$IntervalSeconds = 10,
    [string]$OutputPath = (Join-Path $PSScriptRoot 'dashboard-data.json')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Data

$connectionString = 'Data Source=(localdb)\BluePrismLocalDB;Initial Catalog=BluePrism;Integrated Security=SSPI;Connect Timeout=5;Application Name=ADIB Dashboard Poller'
$outputDirectory = Split-Path -Parent $OutputPath
if (-not (Test-Path -LiteralPath $outputDirectory)) {
    New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
}

function Invoke-ReadOnlyQuery {
    param(
        [System.Data.SqlClient.SqlConnection]$Connection,
        [string]$Sql,
        [datetime]$FromDate,
        [datetime]$ToDateExclusive
    )

    $command = $Connection.CreateCommand()
    $command.CommandText = $Sql
    $command.CommandTimeout = 15
    $fromParameter = $command.Parameters.Add('@FromDate', [System.Data.SqlDbType]::DateTime2)
    $fromParameter.Value = $FromDate
    $toParameter = $command.Parameters.Add('@ToDateExclusive', [System.Data.SqlDbType]::DateTime2)
    $toParameter.Value = $ToDateExclusive

    $reader = $command.ExecuteReader()
    try {
        $rows = [System.Collections.Generic.List[object]]::new()
        while ($reader.Read()) {
            $row = [ordered]@{}
            for ($i = 0; $i -lt $reader.FieldCount; $i++) {
                $value = if ($reader.IsDBNull($i)) { $null } else { $reader.GetValue($i) }
                if ($value -is [datetime]) {
                    if ($reader.GetName($i) -eq 'ActivityDate') {
                        $value = $value.ToString('yyyy-MM-dd')
                    }
                    else {
                        $value = $value.ToString('o')
                    }
                }
                elseif ($value -is [guid]) {
                    $value = $value.ToString()
                }
                $row[$reader.GetName($i)] = $value
            }
            $rows.Add([pscustomobject]$row)
        }
        return $rows.ToArray()
    }
    finally {
        $reader.Dispose()
        $command.Dispose()
    }
}

$processSql = @'
SELECT processid AS ProcessId, name AS ProcessName
FROM dbo.BPAProcess
WHERE ProcessType = N'P'
ORDER BY name;
'@

$sessionDailySql = @'
SELECT
    p.processid AS ProcessId,
    p.name AS ProcessName,
    CONVERT(date, s.startdatetime) AS ActivityDate,
    s.statusid AS StatusId,
    st.description AS Status,
    COUNT_BIG(*) AS SessionCount,
    SUM(CONVERT(bigint, CASE
        WHEN s.exceptiontype IS NOT NULL OR s.exceptionmessage IS NOT NULL THEN 1
        ELSE 0
    END)) AS ExceptionCount
FROM dbo.BPVSessionInfo AS s
INNER JOIN dbo.BPAProcess AS p ON p.processid = s.processid AND p.ProcessType = N'P'
LEFT JOIN dbo.BPAStatus AS st ON st.statusid = s.statusid AND st.type = N'RUN'
WHERE s.startdatetime >= @FromDate
  AND s.startdatetime < @ToDateExclusive
GROUP BY
    p.processid,
    p.name,
    CONVERT(date, s.startdatetime),
    s.statusid,
    st.description
ORDER BY ActivityDate, p.name, s.statusid;
'@

$sessionExceptionSql = @'
SELECT
    p.processid AS ProcessId,
    p.name AS ProcessName,
    CONVERT(date, s.startdatetime) AS ActivityDate,
    COUNT_BIG(*) AS ExceptionCount
FROM dbo.BPVSessionInfo AS s
INNER JOIN dbo.BPAProcess AS p ON p.processid = s.processid AND p.ProcessType = N'P'
WHERE s.startdatetime >= @FromDate
  AND s.startdatetime < @ToDateExclusive
  AND (s.exceptiontype IS NOT NULL OR s.exceptionmessage IS NOT NULL)
GROUP BY p.processid, p.name, CONVERT(date, s.startdatetime)
ORDER BY ActivityDate, p.name;
'@

$queueTransactionSql = @'
SELECT
    COALESCE(NULLIF(i.processname, N''), p.name, N'Unassigned queue item') AS ProcessName,
    CONVERT(date, i.loaded) AS ActivityDate,
    i.status AS ItemStatus,
    COUNT_BIG(*) AS TransactionCount
FROM dbo.BPAWorkQueueItem AS i
LEFT JOIN dbo.BPAWorkQueue AS q ON q.id = i.queueid
LEFT JOIN dbo.BPAProcess AS p ON p.processid = q.processid AND p.ProcessType = N'P'
WHERE i.loaded >= @FromDate
  AND i.loaded < @ToDateExclusive
GROUP BY
    COALESCE(NULLIF(i.processname, N''), p.name, N'Unassigned queue item'),
    CONVERT(date, i.loaded),
    i.status
ORDER BY ActivityDate, ProcessName, i.status;
'@

$queueExceptionSql = @'
SELECT
    COALESCE(NULLIF(i.processname, N''), p.name, N'Unassigned queue item') AS ProcessName,
    CONVERT(date, i.exception) AS ActivityDate,
    i.status AS ItemStatus,
    COUNT_BIG(*) AS ExceptionCount
FROM dbo.BPAWorkQueueItem AS i
LEFT JOIN dbo.BPAWorkQueue AS q ON q.id = i.queueid
LEFT JOIN dbo.BPAProcess AS p ON p.processid = q.processid AND p.ProcessType = N'P'
WHERE i.exception >= @FromDate
  AND i.exception < @ToDateExclusive
GROUP BY
    COALESCE(NULLIF(i.processname, N''), p.name, N'Unassigned queue item'),
    CONVERT(date, i.exception),
    i.status
ORDER BY ActivityDate, ProcessName, i.status;
'@

$activeSessionSql = @'
SELECT
    p.name AS ProcessName,
    s.statusid AS StatusId,
    st.description AS Status,
    s.lastupdated AS LastUpdated
FROM dbo.BPVSessionInfo AS s
INNER JOIN dbo.BPAProcess AS p ON p.processid = s.processid AND p.ProcessType = N'P'
LEFT JOIN dbo.BPAStatus AS st ON st.statusid = s.statusid AND st.type = N'RUN'
WHERE s.enddatetime IS NULL
ORDER BY p.name, s.startdatetime;
'@

$resourceSql = @'
SELECT
    resourceid AS ResourceId,
    name AS ResourceName,
    statusid AS StatusId,
    DisplayStatus,
    processesrunning AS ProcessesRunning,
    lastupdated AS LastUpdated
FROM dbo.BPAResource
ORDER BY name;
'@

while ($true) {
    $connection = New-Object -TypeName System.Data.SqlClient.SqlConnection -ArgumentList $connectionString
    try {
        $fromDate = (Get-Date).Date.AddDays(-$LookbackDays + 1)
        $toDateExclusive = (Get-Date).Date.AddDays(1)
        $connection.Open()

        $processes = @(Invoke-ReadOnlyQuery -Connection $connection -Sql $processSql -FromDate $fromDate -ToDateExclusive $toDateExclusive)
        $sessionDaily = @(Invoke-ReadOnlyQuery -Connection $connection -Sql $sessionDailySql -FromDate $fromDate -ToDateExclusive $toDateExclusive)
        $sessionExceptions = @(Invoke-ReadOnlyQuery -Connection $connection -Sql $sessionExceptionSql -FromDate $fromDate -ToDateExclusive $toDateExclusive)
        $queueTransactions = @(Invoke-ReadOnlyQuery -Connection $connection -Sql $queueTransactionSql -FromDate $fromDate -ToDateExclusive $toDateExclusive)
        $queueExceptions = @(Invoke-ReadOnlyQuery -Connection $connection -Sql $queueExceptionSql -FromDate $fromDate -ToDateExclusive $toDateExclusive)
        $activeSessions = @(Invoke-ReadOnlyQuery -Connection $connection -Sql $activeSessionSql -FromDate $fromDate -ToDateExclusive $toDateExclusive)
        $resources = @(Invoke-ReadOnlyQuery -Connection $connection -Sql $resourceSql -FromDate $fromDate -ToDateExclusive $toDateExclusive)

        $payload = [ordered]@{
            generatedAt = (Get-Date).ToString('o')
            rangeStart = $fromDate.ToString('yyyy-MM-dd')
            rangeEnd = $toDateExclusive.AddDays(-1).ToString('yyyy-MM-dd')
            processes = $processes
            sessionDaily = $sessionDaily
            sessionExceptions = $sessionExceptions
            queueTransactions = $queueTransactions
            queueExceptions = $queueExceptions
            activeSessions = $activeSessions
            resources = $resources
        }
        $json = ConvertTo-Json -InputObject $payload -Depth 8
        $temporaryPath = $OutputPath + '.tmp'
        [System.IO.File]::WriteAllText($temporaryPath, $json, (New-Object System.Text.UTF8Encoding($false)))
        Move-Item -LiteralPath $temporaryPath -Destination $OutputPath -Force
        Write-Host ('[{0}] Dashboard data refreshed.' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
    }
    catch {
        Write-Error ('Dashboard data refresh failed: {0}' -f $_.Exception.Message) -ErrorAction Continue
    }
    finally {
        if ($connection.State -ne [System.Data.ConnectionState]::Closed) {
            $connection.Close()
        }
        $connection.Dispose()
    }
    Start-Sleep -Seconds $IntervalSeconds
}
