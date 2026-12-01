namespace Payroll.API.Models;

public sealed record EmployeePayrollInactivityItem(int EmployeeId, string EmployeeCode, string EmployeeName,
    int ClientId, string ClientName, string WorkLocation, string Kind, string? LastPayrollMonth,
    string? LastPayrollThroughDate, string ReferenceDate, string ReferenceSource, int DaysWithoutPayroll, string EmployeeRoute);

public sealed record EmployeePayrollInactivityPage(string AsOfDate, int ThresholdDays, int Total,
    int PayrollGapCount, int NeverRunCount, int Offset, int Limit, IReadOnlyList<EmployeePayrollInactivityItem> Items);
