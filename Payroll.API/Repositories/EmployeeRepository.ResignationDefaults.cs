using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    public async Task<IReadOnlyList<EmployeeResignationDefault>> ResignationDefaultsAsync(EmployeeResignationDefaultsRequest request)
    {
        if (request.ClientId<=0 || request.EmployeeIds is null || request.EmployeeIds.Count is <1 or >1000 || request.EmployeeIds.Any(id => id <= 0) || request.EmployeeIds.Distinct().Count()!=request.EmployeeIds.Count)
            throw new InvalidOperationException("Select 1–1,000 employees from one client.");
        await using var db=Connection(); await db.OpenAsync();
        await using var tx=await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead,true);
        var selected=(await db.QueryAsync<Employee>("SELECT Id,ClientId,EmployeeCode,FirstName,LastName FROM employees WHERE ClientId=@ClientId AND Id IN @Ids ORDER BY FirstName,LastName,Id",
            new { request.ClientId, Ids = request.EmployeeIds }, tx)).ToList();
        if(selected.Count!=request.EmployeeIds.Count) throw new InvalidOperationException("Every selected employee must belong to this client.");
        var paid = (await db.QueryAsync<EmployeeExitPayrollProof.PayrollRow>(PaidResignationCyclesSql, new { request.ClientId, Ids = request.EmployeeIds }, tx)).ToLookup(row => row.EmployeeId);
        await tx.RollbackAsync();
        return selected.Select(e=>EmployeeExitPayrollProof.Default(request.ClientId,e.Id,e.EmployeeCode,$"{e.FirstName} {e.LastName}".Trim(),paid[e.Id])).ToList();
    }

    // Read only the latest actually paid regular period per employee. Another
    // employee in a Partially Paid run is not evidence that this person was paid.
    internal const string PaidResignationCyclesSql = """
WITH latest AS (
 SELECT pe.EmployeeId,MAX(pr.PayPeriod) PayPeriod
 FROM payrunemployees pe JOIN payruns pr ON pr.Id=pe.PayRunId AND pe.ClientId=pr.ClientId
 WHERE pr.ClientId=@ClientId AND pe.EmployeeId IN @Ids AND pe.IsSkipped=FALSE AND pe.PaymentStatus='Paid' AND pr.RunType='Regular'
 GROUP BY pe.EmployeeId
)
SELECT pr.Id PayRunId,pr.ClientId,pe.EmployeeId,pr.PayPeriod,pr.RunType,pr.Status,pe.PaymentStatus,pe.IsSkipped,pe.DetailsJson
FROM latest JOIN payrunemployees pe ON pe.EmployeeId=latest.EmployeeId
JOIN payruns pr ON pr.Id=pe.PayRunId AND pr.PayPeriod=latest.PayPeriod AND pe.ClientId=pr.ClientId
WHERE pr.ClientId=@ClientId AND pe.IsSkipped=FALSE AND pe.PaymentStatus='Paid' AND pr.RunType='Regular'
ORDER BY pe.EmployeeId,pr.Id DESC
""";
}
