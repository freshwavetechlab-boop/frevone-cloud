using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private static async Task AddInactivityExcelEvidenceAsync(MySqlConnection db, MySqlTransaction transaction,
        InactivityEmployee[] employees, int[] clients, Dictionary<int, InactivityPayrollEvidence> activity, CancellationToken token)
    {
        var tables = (await db.QueryAsync<string>(new CommandDefinition(@"
SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE()
AND table_name IN ('excel_payslip_batches','excel_payslip_calculation_sources');", transaction: transaction, cancellationToken: token))).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (!tables.Contains("excel_payslip_batches")) return;
        var hasSources = tables.Contains("excel_payslip_calculation_sources");
        // Stored link metadata is server-owned. Read identity projections only, never the full saved salary batch/source JSON.
        var headers = (await db.QueryAsync<InactivityExcelHeader>(new CommandDefinition(@"
SELECT b.client_id ClientId,b.id BatchId,JSON_UNQUOTE(JSON_EXTRACT(b.batch_json,'$.month')) Month,
CAST(JSON_EXTRACT(b.batch_json,'$.profileLinks') AS CHAR) ProfileLinksJson," + (hasSources ? @"
(s.batch_id IS NOT NULL) HasSource,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(s.source_json,'$.sheetName')),'') SourceSheet,
COALESCE(JSON_EXTRACT(s.source_json,'$.headerRow'),0) SourceHeader,
CAST(JSON_EXTRACT(s.source_json,'$.columns') AS CHAR) SourceColumnsJson
FROM excel_payslip_batches b LEFT JOIN excel_payslip_calculation_sources s ON s.client_id=b.client_id AND s.batch_id=b.id" : @"
FALSE HasSource,'' SourceSheet,0 SourceHeader,NULL SourceColumnsJson FROM excel_payslip_batches b") + @"
 WHERE b.client_id IN @Clients ORDER BY b.client_id,b.id;", new { Clients = clients }, transaction, cancellationToken: token))).ToArray();
        if (headers.Length == 0) return;
        var rows = await db.QueryAsync<InactivityExcelRow>(new CommandDefinition(@"
SELECT b.client_id ClientId,b.id BatchId,COALESCE(r.RowId,'') RowId,r.SourceRow,
COALESCE(r.EmployeeCode,'') EmployeeCode,COALESCE(r.EmployeeName,'') EmployeeName,
CAST(JSON_EXTRACT(b.batch_json,CONCAT('$.rows[',r.Ordinal-1,'].information')) AS CHAR) InformationJson
FROM excel_payslip_batches b JOIN JSON_TABLE(b.batch_json,'$.rows[*]' COLUMNS (
Ordinal FOR ORDINALITY,RowId VARCHAR(100) PATH '$.id' NULL ON EMPTY,
SourceRow INT PATH '$.sourceRow' NULL ON EMPTY,EmployeeCode VARCHAR(190) PATH '$.employeeCode' NULL ON EMPTY,
EmployeeName VARCHAR(500) PATH '$.employeeName' NULL ON EMPTY)) r ON TRUE
WHERE b.client_id IN @Clients ORDER BY b.client_id,b.id,r.Ordinal;", new { Clients = clients }, transaction, cancellationToken: token));
        var batches = new Dictionary<(int, string), ExcelPayslipBatch>();
        foreach (var header in headers)
        {
            token.ThrowIfCancellationRequested();
            if (InactivityPayrollThrough(header.Month) is null) continue;
            var links = string.IsNullOrWhiteSpace(header.ProfileLinksJson) ? null
                : JsonSerializer.Deserialize<List<ExcelPayslipProfileLink>>(header.ProfileLinksJson, InactivityJson);
            batches[(header.ClientId, header.BatchId)] = new()
            { Id = header.BatchId, ClientId = header.ClientId, Month = header.Month, ProfileLinks = links };
        }
        foreach (var row in rows)
        {
            token.ThrowIfCancellationRequested();
            if (!batches.TryGetValue((row.ClientId, row.BatchId), out var batch)) continue;
            batch.Rows.Add(new()
            {
                Id = row.RowId, SourceRow = row.SourceRow, EmployeeCode = row.EmployeeCode, EmployeeName = row.EmployeeName,
                Information = string.IsNullOrWhiteSpace(row.InformationJson) ? []
                    : JsonSerializer.Deserialize<List<ExcelPayslipText>>(row.InformationJson, InactivityJson) ?? []
            });
        }
        var sourceByBatch = await ReadInactivityIdentitySourcesAsync(db, transaction, headers, token);
        // These directory projections are read-only during matching; build them once per client,
        // rather than allocating the same arrays again for every saved month/batch.
        var batchClients = batches.Values.Select(batch => batch.ClientId).ToHashSet();
        var directoryByClient = employees.GroupBy(employee => employee.ClientId).Where(group => batchClients.Contains(group.Key))
            .ToDictionary(group => group.Key, group =>
        {
            token.ThrowIfCancellationRequested();
            var masters = group.Select(employee => new ExcelPayslipRepository.EmploymentMaster
            {
                Id = employee.EmployeeId, ClientId = employee.ClientId, EmployeeCode = employee.EmployeeCode,
                FirstName = employee.FirstName, LastName = employee.LastName, Pan = employee.Pan, Aadhaar = employee.Aadhaar,
                Uan = employee.Uan, WorkLocation = employee.WorkLocation, IsActive = employee.IsActive, Eligible = employee.IsEligible
            }).ToArray();
            var identities = masters.Select(master => new ExcelPayrollSetupRepository.Identity
            {
                Id = master.Id, ClientId = master.ClientId, EmployeeCode = master.EmployeeCode.Trim(), Name = $"{master.FirstName} {master.LastName}".Trim(),
                Pan = master.Pan, Aadhaar = master.Aadhaar, Uan = master.Uan, WorkLocation = master.WorkLocation,
                IsActive = master.IsActive, EligibleForMonth = master.Eligible
            }).ToArray();
            var codeCounts = identities.GroupBy(identity => identity.EmployeeCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(codes => codes.Key, codes => codes.Count(), StringComparer.OrdinalIgnoreCase);
            return (Masters: masters, Identities: identities, CodeCounts: codeCounts);
        });
        foreach (var batch in batches.Values)
        {
            token.ThrowIfCancellationRequested();
            var directory = directoryByClient[batch.ClientId];
            var source = sourceByBatch.GetValueOrDefault((batch.ClientId, batch.Id));
            // Reuse the existing identity witness and government-ID conflict rules for durable/strong profile links.
            var links = ExcelPayslipRepository.ProfileBindings(batch, source, directory.Masters);
            var linked = links.Select(link => link.RowId).ToHashSet(StringComparer.Ordinal);
            var through = InactivityPayrollThrough(batch.Month)!.Value;
            foreach (var link in links) AddInactivityEvidence(activity, link.EmployeeId, batch.Month, through);
            var unmatched = batch.Rows.Where(row => !linked.Contains(row.Id)).ToArray();
            if (unmatched.Length == 0) continue;
            var rowIdCounts = batch.Rows.GroupBy(row => row.Id, StringComparer.Ordinal)
                .ToDictionary(group => group.Key, group => group.Count(), StringComparer.Ordinal);
            var sourceRowCounts = batch.Rows.GroupBy(row => row.SourceRow).ToDictionary(group => group.Key, group => group.Count());
            var codeCounts = batch.Rows.GroupBy(row => row.EmployeeCode.Trim(), StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.Count(), StringComparer.OrdinalIgnoreCase);
            var sourceCounts = source?.Rows.GroupBy(row => row.SourceRow).ToDictionary(group => group.Key, group => group.Count());
            foreach (var row in unmatched)
            {
                token.ThrowIfCancellationRequested();
                // The row itself belongs to both sets: their union contains one row iff each
                // ID/source-row set contains one row. Keep the original OR-duplicate rule.
                if (string.IsNullOrWhiteSpace(row.EmployeeCode) || rowIdCounts[row.Id] != 1 || sourceRowCounts[row.SourceRow] != 1
                    || codeCounts[row.EmployeeCode.Trim()] != 1
                    || directory.CodeCounts.GetValueOrDefault(row.EmployeeCode.Trim()) != 1
                    || sourceCounts is not null && sourceCounts.GetValueOrDefault(row.SourceRow) > 1) continue;
                if (row.Information.GroupBy(item => ExcelPayslipMasterSynchronization.ProfileIdentityKey(item.Label))
                    .Where(group => group.Key is "pan" or "aadhaar" or "uan")
                    .Any(group => group.Select(item => ExcelPayrollSetupRepository.PayrollIdentityValue(item.Value)).Where(value => value.Length > 0).Distinct().Count() > 1)) continue;
                var information = ExcelPayrollSetupRepository.SourceInformation(row, source);
                var issues = new List<ExcelPayrollSetupIssue>();
                var match = ExcelPayrollSetupRepository.MatchIdentity(new() { Id = row.Id, SourceRow = row.SourceRow,
                    EmployeeCode = row.EmployeeCode.Trim(), EmployeeName = row.EmployeeName }, information, directory.Identities, null, issues);
                if (match is not null && issues.Count == 0) AddInactivityEvidence(activity, match.Id, batch.Month, through);
            }
        }
    }

    private static async Task<Dictionary<(int, string), ExcelPayslipCalculationSource>> ReadInactivityIdentitySourcesAsync(
        MySqlConnection db, MySqlTransaction transaction, InactivityExcelHeader[] headers, CancellationToken token)
    {
        var sources = new Dictionary<(int, string), ExcelPayslipCalculationSource>();
        var parameters = new DynamicParameters();
        var sourceTerms = new List<string>();
        var columnTerms = new List<string>();
        foreach (var header in headers.Where(header => header.HasSource))
        {
            token.ThrowIfCancellationRequested();
            List<ExcelPayslipCalculationColumn> columns = string.IsNullOrWhiteSpace(header.SourceColumnsJson) ? []
                : JsonSerializer.Deserialize<List<ExcelPayslipCalculationColumn>>(header.SourceColumnsJson, InactivityJson) ?? [];
            var identityColumns = columns.Where(column => ExcelPayslipMasterSynchronization.ProfileIdentityKey(column.SourceHeader).Length > 0
                || ExcelPayslipMasterSynchronization.ProfileIdentityKey(column.Label).Length > 0).ToList();
            // Match exactly the source identity projection hashed by ProfileIdentityHash, without salary/formula cells.
            var index = sourceTerms.Count;
            parameters.Add("SourceClient" + index, header.ClientId); parameters.Add("SourceBatch" + index, header.BatchId);
            var term = $"(s.client_id=@SourceClient{index} AND s.batch_id=@SourceBatch{index})";
            sourceTerms.Add(term);
            if (identityColumns.Count > 0)
            {
                // Dapper appends numeric item suffixes to list parameters. A batch-number-only
                // suffix lets batch 1's generated IdentityColumns11 collide with batch 11's list.
                var identityParameter = $"IdentityColumns_{index}_Values";
                parameters.Add(identityParameter, identityColumns.Select(column => column.ColumnIndex).ToArray());
                columnTerms.Add($"({term} AND c.ColumnIndex IN @{identityParameter})");
            }
            sources[(header.ClientId, header.BatchId)] = new()
            { SheetName = header.SourceSheet, HeaderRow = header.SourceHeader, Columns = identityColumns };
        }
        if (sources.Count == 0) return sources;
        var cells = await db.QueryAsync<InactivityIdentityCell>(new CommandDefinition(@"
SELECT s.client_id ClientId,s.batch_id BatchId,r.Ordinal,r.SourceRow,c.ColumnIndex,
CAST(JSON_EXTRACT(s.source_json,CONCAT('$.rows[',r.Ordinal-1,'].cells[',c.ColumnIndex,']')) AS CHAR) CellJson
FROM excel_payslip_calculation_sources s
JOIN JSON_TABLE(s.source_json,'$.rows[*]' COLUMNS(Ordinal FOR ORDINALITY,SourceRow INT PATH '$.sourceRow')) r ON TRUE
LEFT JOIN JSON_TABLE(s.source_json,'$.columns[*]' COLUMNS(ColumnIndex INT PATH '$.columnIndex')) c ON "
            + (columnTerms.Count == 0 ? "FALSE" : string.Join(" OR ", columnTerms)) + " WHERE " + string.Join(" OR ", sourceTerms)
            + " ORDER BY s.client_id,s.batch_id,r.Ordinal,c.ColumnIndex;", parameters, transaction, cancellationToken: token));
        foreach (var group in cells.GroupBy(cell => (cell.ClientId, cell.BatchId, cell.Ordinal, cell.SourceRow)))
        {
            token.ThrowIfCancellationRequested();
            var row = new ExcelPayslipCalculationSourceRow { SourceRow = group.Key.SourceRow };
            foreach (var cell in group.Where(cell => cell.ColumnIndex is >= 0))
            {
                // Excel's own column limit bounds allocation; invalid stored metadata establishes no profile witness.
                var columnIndex = cell.ColumnIndex!.Value;
                if (columnIndex > 16383) continue;
                while (row.Cells.Count <= columnIndex) row.Cells.Add(null);
                row.Cells[columnIndex] = string.IsNullOrWhiteSpace(cell.CellJson) || cell.CellJson == "null" ? null
                    : JsonSerializer.Deserialize<ExcelPayslipCalculationCell>(cell.CellJson, InactivityJson);
            }
            sources[(group.Key.ClientId, group.Key.BatchId)].Rows.Add(row);
        }
        return sources;
    }

    private sealed class InactivityExcelHeader
    {
        public int ClientId { get; set; }
        public string BatchId { get; set; } = "";
        public string Month { get; set; } = "";
        public string? ProfileLinksJson { get; set; }
        public bool HasSource { get; set; }
        public string SourceSheet { get; set; } = "";
        public int SourceHeader { get; set; }
        public string? SourceColumnsJson { get; set; }
    }
    private sealed class InactivityExcelRow
    {
        public int ClientId { get; set; }
        public string BatchId { get; set; } = "";
        public string RowId { get; set; } = "";
        public int SourceRow { get; set; }
        public string EmployeeCode { get; set; } = "";
        public string EmployeeName { get; set; } = "";
        public string? InformationJson { get; set; }
    }
    private sealed class InactivityIdentityCell
    {
        public int ClientId { get; set; }
        public string BatchId { get; set; } = "";
        public int Ordinal { get; set; }
        public int SourceRow { get; set; }
        public int? ColumnIndex { get; set; }
        public string? CellJson { get; set; }
    }
}
