using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using System.Text.Json;

namespace Payroll.API.Repositories;

public partial class RecruitmentRepository(IConfiguration configuration)
{
    private MySqlConnection Db() => new(configuration.GetConnectionString("Default"));
    private static readonly HashSet<string> CentralDropdownTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "Recruitment Status",
        "Position Status",
        "Publishing Channel",
        "Assignment Priority",
        "Recruitment Source",
        "Hiring Type",
        "Position Category",
        "Experience Range",
        "Budget Amount",
        "Interview Type",
        "Interview Result",
        "Interview Round",
        "Candidate Status",
        "Offer Status"
    };

    public async Task InitializeAsync()
    {
        await using var db = Db();
        await db.OpenAsync();
        await EnsureTablesAsync(db);
        await EnsureRequisitionQualificationCapacityAsync(db);
        await EnsureCatalogAsync(db);
    }

    public async Task<RecruitmentOptions> GetOptionsAsync(int employeeId, int? clientId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        await EnsureTablesAsync(db);
        var employee = employeeId > 0 ? await db.QueryFirstOrDefaultAsync<RequesterRow>("SELECT Id,ClientId,Department FROM employees WHERE Id=@EmployeeId", new { EmployeeId = employeeId }) : null;
        var scopeClientId = clientId ?? user.ClientId ?? employee?.ClientId ?? 0;
        var moduleEnabled = HasRecruitmentAccess(user);
        var enabled = HasRecruitmentCreateAccess(user);
        var options = new RecruitmentOptions
        {
            ModuleEnabled = moduleEnabled,
            Enabled = enabled,
            AllowReplacementHiring = true,
            EnableInternalHiring = true,
            EnableReferralHiring = true,
            ClientName = await db.ExecuteScalarAsync<string>("SELECT COALESCE(Name,'') FROM clients WHERE Id=@ClientId", new { ClientId = scopeClientId }) ?? ""
        };
        options.PositionCategories = (await MasterValuesAsync(db, scopeClientId, "Position Category")).ToList();
        options.ExperienceRanges = (await MasterValuesAsync(db, scopeClientId, "Experience Range")).ToList();
        options.HiringTypes = (await MasterValuesAsync(db, scopeClientId, "Hiring Type")).ToList();
        options.EmploymentTypes = await DropdownValuesAsync(db, scopeClientId, "Employment Type");
        options.Departments = await DropdownOrEmployeeValuesAsync(db, scopeClientId, "Department", "Department");
        options.Designations = await DropdownOrEmployeeValuesAsync(db, scopeClientId, "Designation", "Designation");
        options.Grades = await DropdownOrEmployeeValuesAsync(db, scopeClientId, "Employee Grade", "Grade");
        options.BusinessUnits = await DropdownValuesAsync(db, scopeClientId, "Business Unit");
        options.CostCenters = await DropdownValuesAsync(db, scopeClientId, "Cost Center");
        options.WorkLocations = (await db.QueryAsync<string>("SELECT Name FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE ORDER BY Name", new { ClientId = scopeClientId })).ToList();
        options.Employees = (await db.QueryAsync<EmployeeLookup>(@"SELECT Id,EmployeeCode,CONCAT(FirstName,' ',COALESCE(LastName,'')) EmployeeName,Department,Designation FROM employees WHERE ClientId=@ClientId AND IsActive=TRUE ORDER BY FirstName,LastName", new { ClientId = scopeClientId })).ToList();
        if (!HasRecruitmentAccess(user)) options.ValidationMessages.Add("Your role does not have recruitment access permission.");
        else if (!enabled) options.ValidationMessages.Add("Your role requires the recruitment.rfr.create permission to create hiring requests.");
        if (options.PositionCategories.Count == 0) options.ValidationMessages.Add("No active Position Category is configured in Dropdown Masters.");
        if (options.ExperienceRanges.Count == 0) options.ValidationMessages.Add("No active Experience Range is configured in Dropdown Masters.");
        if (options.HiringTypes.Count == 0) options.ValidationMessages.Add("No active Hiring Type is configured in Dropdown Masters.");
        return options;
    }

    public async Task<IEnumerable<RecruitmentRequisition>> GetMineAsync(int employeeId, int? clientId)
    {
        await using var db = Db();
        await db.OpenAsync();
        return await db.QueryAsync<RecruitmentRequisition>(ListSql("WHERE @EmployeeId>0 AND r.RequestedByEmployeeId=@EmployeeId AND (@ClientId IS NULL OR r.ClientId=@ClientId) ORDER BY r.UpdatedAt DESC"), new { EmployeeId = employeeId, ClientId = clientId });
    }

    public async Task<IEnumerable<RecruitmentRequisition>> GetMineAsync(AuthUser user)
    {
        await using var db = Db(); await db.OpenAsync();
        var rows = await db.QueryAsync<RecruitmentRequisition>(ListSql(@"WHERE
(r.RequesterUserId=@UserId OR r.RequestedByUserId=@UserId OR (@EmployeeId>0 AND r.RequestedByEmployeeId=@EmployeeId))
AND (@ClientId IS NULL OR r.ClientId=@ClientId) ORDER BY r.UpdatedAt DESC"), new { UserId = user.Id, user.EmployeeId, user.ClientId });
        return await RecruitmentAccessScope.FilterAsync(db, user, rows, row => row.ClientId, row => row.JobLocation);
    }

    public async Task<IEnumerable<RecruitmentRequisition>> SearchAsync(RecruitmentSearchRequest request, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var clientId = user.ClientId ?? request.ClientId;
        var where = @"WHERE (@ClientId IS NULL OR r.ClientId=@ClientId)
AND (@Status='' OR r.Status=@Status)
AND (@Department='' OR r.Department=@Department)
AND (@HiringType='' OR r.HiringType=@HiringType)
AND (@EmploymentType='' OR r.EmploymentType=@EmploymentType)
AND (@Priority='' OR r.HiringPriority=@Priority)
AND (@BusinessUnit='' OR r.BusinessUnit=@BusinessUnit)
AND (@PositionCategory='' OR r.PositionCategory=@PositionCategory)
AND (@Experience='' OR r.ExperienceRange=@Experience)
AND (@Location='' OR r.JobLocation=@Location)
AND (@Project='' OR r.Project=@Project)
AND (@ReplacementHiring IS NULL OR r.IsReplacement=@ReplacementHiring)
AND (@BudgetMin IS NULL OR r.BudgetAmount>=@BudgetMin)
AND (@BudgetMax IS NULL OR r.BudgetAmount<=@BudgetMax)
AND (@DateFrom IS NULL OR r.RequestDate>=@DateFrom)
AND (@DateTo IS NULL OR r.RequestDate<=@DateTo)
AND (@Query='' OR CONCAT(r.RfrNumber,' ',r.PositionTitle,' ',r.Department,' ',r.Project,' ',COALESCE(c.Name,''),' ',COALESCE(requesterUser.DisplayName,''),' ',COALESCE(requesterUser.Email,''),' ',COALESCE(requester.FirstName,''),' ',COALESCE(requester.LastName,'')) LIKE CONCAT('%',@Query,'%'))
ORDER BY r.UpdatedAt DESC LIMIT 500";
        var rows = await db.QueryAsync<RecruitmentRequisition>(ListSql(where), new { ClientId = clientId, request.Status, request.Department, request.HiringType, request.EmploymentType, request.Priority, request.BusinessUnit, request.PositionCategory, request.Experience, request.Location, request.Project, request.ReplacementHiring, request.BudgetMin, request.BudgetMax, request.DateFrom, request.DateTo, request.Query });
        return await RecruitmentAccessScope.FilterAsync(db, user, rows, row => row.ClientId, row => row.JobLocation);
    }

    public async Task<RecruitmentRequisition?> GetAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentRequisition>(ListSql("WHERE r.Id=@Id"), new { Id = id });
        if (row is null) return null;
        if (CanView(row, user) && await RecruitmentAccessScope.CanAccessLocationAsync(db, user, row.ClientId, row.JobLocation)) return row;
        return null;
    }

    public async Task<RecruitmentRequisitionEditImpact?> GetEditImpactAsync(long id, AuthUser user)
    {
        var row = await GetAsync(id, user);
        if (row is null || !RecruitmentPermissions.CanEditRequisition(user, row)) return null;
        await using var db = Db();
        await db.OpenAsync();
        return await RecruitmentRequisitionEditPolicy.GetImpactAsync(db, id);
    }

    public async Task<(RecruitmentRequisition? Row, string Error)> SaveDraftAsync(SaveRecruitmentRequisition request, AuthUser user)
    {
        var textErrors = RecruitmentRequisitionTextLimits.Validate(request);
        if (textErrors.Count > 0) return (null, string.Join("\n", textErrors.Select(error => error.Message)));
        var budgetError = ValidateBudgetAmount(request);
        if (budgetError.Length > 0) return (null, budgetError);
        await using var db = Db();
        await db.OpenAsync();
        await EnsureTablesAsync(db);
        var canManage = user.Permissions.Contains("recruitment.manage", StringComparer.OrdinalIgnoreCase)
            || user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);
        RecruitmentRequisition? existing = null;
        if (request.Id > 0)
        {
            existing = await db.QueryFirstOrDefaultAsync<RecruitmentRequisition>("SELECT * FROM recruitment_requisitions WHERE Id=@Id", new { request.Id });
            if (existing is null || !RecruitmentPermissions.CanEditRequisition(user, existing)
                || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, existing.ClientId, existing.JobLocation))
                return (null, "The hiring request is outside your edit permissions or client/location scope.");
            var canEditApproved = existing.Status == "Approved";
            if (existing.Status is not ("Draft" or "Sent Back") && !canEditApproved) return (null, "Only draft, sent back, or approved requests can be edited. Approved requests require the creator or a settings administrator.");
            if (request.ClientId is > 0 && request.ClientId.Value != existing.ClientId)
                return (null, "A requisition's client cannot be changed after creation.");
            if (request.RequestedByEmployeeId is > 0 && request.RequestedByEmployeeId.Value != existing.RequestedByEmployeeId)
                return (null, "A requisition's requester cannot be changed after creation.");
            if (request.RequesterUserId is > 0 && request.RequesterUserId != existing.RequesterUserId)
                return (null, "A requisition's requester cannot be changed after creation.");
            if (canEditApproved)
            {
                var consumedPositions = await db.ExecuteScalarAsync<int?>(@"SELECT FilledPositions+CancelledPositions+OnHoldPositions
FROM recruitment_open_positions WHERE RequisitionId=@Id", new { request.Id });
                if (consumedPositions.HasValue && request.NumberOfOpenings < consumedPositions.Value)
                    return (null, $"Openings cannot be less than {consumedPositions.Value}; that many positions are already filled, cancelled, or on hold.");
            }
        }
        var clientId = existing?.ClientId ?? user.ClientId ?? request.ClientId ?? 0;
        if (!SelectedClientAccess.Allows(user, clientId)) return (null, "Select a client within your assigned scope.");
        request.RequesterUserId = existing is not null ? existing.RequesterUserId
            : request.RequesterUserId ?? (canManage ? (int?)null : user.Id);
        if (existing is null && (request.RequesterUserId is not > 0
            || !await IsRequesterUserSelectionAllowedAsync(db, user, clientId, request.RequesterUserId.Value)))
            return (null, "Select an active authorized employer user for this client's hiring request. Configure a requester user if none is available.");
        // Legacy employee identity is kept only for existing history. New
        // requester selection uses auth users and never creates/looks up staff.
        var employee = new RequesterRow { Id = existing?.RequestedByEmployeeId ?? 0, ClientId = clientId, Department = existing?.Department ?? "" };
        var budgetChanged = request.BudgetAvailable && (existing is null || !existing.BudgetAvailable
            || existing.BudgetApprovalStatus is "Rejected" or "Sent Back" or "Failed" or "Cancelled"
            || existing.BudgetAmount != request.BudgetAmount || existing.Currency != request.Currency
            || existing.NumberOfOpenings != request.NumberOfOpenings
            || (request.BudgetApproverUserId is > 0 && existing.BudgetApproverUserId != request.BudgetApproverUserId));
        request.BudgetApproverUserId ??= existing?.BudgetApproverUserId;
        if (budgetChanged && request.BudgetApproverUserId is not > 0)
            return (null, "Select the user who must approve this hiring budget.");
        if (request.BudgetAvailable && request.BudgetApproverUserId is > 0)
        {
            var validApprover = await db.ExecuteScalarAsync<bool>("SELECT COUNT(*)>0 FROM authusers u WHERE u.Id=@Id AND " + BudgetApproverClientPredicate, new { Id = request.BudgetApproverUserId, ClientId = clientId });
            if (!validApprover) return (null, "Select an active budget approver assigned to this client.");
        }
        if (!await RecruitmentAccessScope.CanAccessLocationAsync(db, user, clientId, request.JobLocation)) return (null, "The selected job location is outside your recruitment visibility scope.");
        var enabled = canManage || await IsRequesterAllowedAsync(user);
        if (!enabled) return (null, "Your role does not allow hiring request creation.");
        var validation = await ValidateAsync(db, request, clientId);
        if (!string.IsNullOrWhiteSpace(validation)) return (null, validation);
        if (existing is not null && request.WorkOrderId is null && request.WorkOrderLineNumber is null)
        {
            request.WorkOrderId = existing.WorkOrderId;
            request.WorkOrderLineNumber = existing.WorkOrderLineNumber;
        }
        if (existing is not null && request.WorkOrderId == existing.WorkOrderId && request.WorkOrderLineNumber is not > 0)
            request.WorkOrderLineNumber = existing.WorkOrderLineNumber;
        if (request.WorkOrderId is not > 0 && request.WorkOrderReview is null)
        {
            var activeWorkOrders = (await db.QueryAsync<long>(@"SELECT Id FROM recruitment_work_orders
WHERE ClientId=@ClientId AND Status IN ('Draft','Active') ORDER BY ReceivedAtUtc DESC,Id DESC LIMIT 2",
                new { ClientId = clientId })).ToList();
            if (activeWorkOrders.Count == 1) request.WorkOrderId = activeWorkOrders[0];
        }
        if (request.WorkOrderLineNumber is > 0 && request.WorkOrderId is not > 0)
            return (null, "A work-order line cannot be selected without its work order.");
        if (request.WorkOrderId is <= 0)
        {
            request.WorkOrderId = null;
            request.WorkOrderLineNumber = null;
        }
        else if (request.WorkOrderLineNumber is <= 0)
        {
            request.WorkOrderLineNumber = null;
        }

        SaveRecruitmentWorkOrder? reviewedWorkOrder = null;
        if (request.WorkOrderReview is { } review)
        {
            var reviewError = ValidateWorkOrderReview(review, clientId, user, request.WorkOrderId is > 0);
            if (reviewError.Length > 0) return (null, reviewError);
            RecruitmentWorkOrder? linked = null;
            if (request.WorkOrderId is > 0)
            {
                linked = await db.QueryFirstOrDefaultAsync<RecruitmentWorkOrder>(
                    "SELECT * FROM recruitment_work_orders WHERE Id=@Id AND ClientId=@ClientId",
                    new { Id = request.WorkOrderId, ClientId = clientId });
                if (linked is null) return (null, "The linked work order was not found for this client.");
                if (RecruitmentAccessScope.IsRestricted(user))
                {
                    var locations = (await db.QueryAsync<string>("SELECT Location FROM recruitment_work_order_lines WHERE WorkOrderId=@Id", new { Id = linked.Id })).ToList();
                    var visible = await RecruitmentAccessScope.FilterAsync(db, user, locations, _ => clientId, location => location);
                    if (visible.Count != locations.Count) return (null, "This work order includes locations outside your scope and cannot be edited from a restricted account.");
                }
            }
            reviewedWorkOrder = new SaveRecruitmentWorkOrder
            {
                Id = linked?.Id ?? 0, ClientId = clientId, WorkOrderNumber = review.WorkOrderNumber.Trim(),
                ReceivedAtUtc = review.ReceivedAtUtc, Status = review.Status, Remarks = review.Remarks.Trim(),
                ReceivedFrom = linked?.ReceivedFrom ?? await db.ExecuteScalarAsync<string>("SELECT Name FROM clients WHERE Id=@Id", new { Id = clientId }) ?? "",
                Subject = linked?.Subject ?? "", OverallSlaMinutes = 0,
            };
        }

        await EnsureRequisitionQualificationCapacityAsync(db);
        var newRfrNumber = existing is null ? await NextRfrNumberAsync(db, clientId) : "";
        if (request.WorkOrderId is not > 0 && reviewedWorkOrder is null)
        {
            reviewedWorkOrder = new SaveRecruitmentWorkOrder
            {
                ClientId = clientId, WorkOrderNumber = $"AUTO-WO-{existing?.RfrNumber ?? newRfrNumber}",
                ReceivedAtUtc = request.RequestDate?.Date ?? existing?.RequestDate.Date ?? DateTime.UtcNow.Date,
                ReceivedFrom = await db.ExecuteScalarAsync<string>("SELECT Name FROM clients WHERE Id=@Id", new { Id = clientId }) ?? "",
                Subject = request.PositionTitle, Remarks = "Automatically created from the hiring request.", Status = "Draft", OverallSlaMinutes = 0,
            };
        }
        await using var transaction = await db.BeginTransactionAsync();
        if (existing is not null)
        {
            var locked = await db.QuerySingleAsync<RecruitmentRequisition>("SELECT * FROM recruitment_requisitions WHERE Id=@Id FOR UPDATE", new { existing.Id }, transaction);
            if (locked.Status != existing.Status || locked.UpdatedAt != existing.UpdatedAt
                || !RecruitmentPermissions.CanEditRequisition(user, locked))
                return (null, "This hiring request changed while saving. Reopen it and review the latest details.");
            await db.QueryAsync<long>("SELECT Id FROM recruitment_open_positions WHERE RequisitionId=@Id FOR UPDATE", new { existing.Id }, transaction);
            var consumed = await db.ExecuteScalarAsync<int?>("SELECT FilledPositions+CancelledPositions+OnHoldPositions FROM recruitment_open_positions WHERE RequisitionId=@Id", new { existing.Id }, transaction);
            if (consumed.HasValue && request.NumberOfOpenings < consumed.Value)
                return (null, $"Openings cannot be less than {consumed.Value}; that many positions are already filled, cancelled, or on hold.");
            var impact = await RecruitmentRequisitionEditPolicy.GetImpactAsync(db, existing.Id, transaction);
            var confirmationError = RecruitmentRequisitionEditPolicy.ValidateConfirmation(impact, request.ConfirmPublishedChanges);
            if (confirmationError.Length > 0) return (null, confirmationError);
        }
        if (reviewedWorkOrder is not null)
        {
            if (reviewedWorkOrder.WorkOrderNumber.Length == 0)
                reviewedWorkOrder.WorkOrderNumber = $"AUTO-WO-{existing?.RfrNumber ?? newRfrNumber}";
            var duplicate = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_work_orders
WHERE ClientId=@ClientId AND WorkOrderNumber=@WorkOrderNumber AND Id<>@Id", reviewedWorkOrder, transaction);
            if (duplicate > 0) return (null, "This work order number already exists for the client.");
            try
            {
                var (workOrderId, reviewError) = await RecruitmentCaseRepository.SaveWorkOrderHeaderAsync(db, transaction, reviewedWorkOrder, user, headerOnly: true);
                if (reviewError.Length > 0) return (null, reviewError);
                request.WorkOrderId = workOrderId;
            }
            catch (MySqlException exception) when (exception.Number == 1062)
            {
                return (null, "This work order number already exists for the client.");
            }
        }
        WorkOrderLinkRow? workOrderLink = null;
        if (request.WorkOrderId.HasValue)
        {
            if (request.WorkOrderLineNumber is > 0)
            {
                workOrderLink = await db.QueryFirstOrDefaultAsync<WorkOrderLinkRow>(@"SELECT line.Id,workOrder.ClientId,line.RequisitionId
FROM recruitment_work_order_lines line
JOIN recruitment_work_orders workOrder ON workOrder.Id=line.WorkOrderId
WHERE line.WorkOrderId=@WorkOrderId AND line.LineNumber=@WorkOrderLineNumber AND line.Status<>'Superseded' FOR UPDATE",
                    new { request.WorkOrderId, request.WorkOrderLineNumber }, transaction);
            }
            else
            {
                var workOrder = await db.QueryFirstOrDefaultAsync<WorkOrderLinkRow>(@"SELECT Id,ClientId,NULL RequisitionId
FROM recruitment_work_orders WHERE Id=@WorkOrderId FOR UPDATE", new { request.WorkOrderId }, transaction);
                if (workOrder is not null && workOrder.ClientId == clientId)
                {
                    var availableLine = await db.QueryFirstOrDefaultAsync<WorkOrderLinkRow>(@"SELECT line.Id,workOrder.ClientId,line.RequisitionId,line.LineNumber
FROM recruitment_work_order_lines line
JOIN recruitment_work_orders workOrder ON workOrder.Id=line.WorkOrderId
WHERE line.WorkOrderId=@WorkOrderId AND line.Status<>'Superseded'
AND ((@RequisitionId>0 AND line.RequisitionId=@RequisitionId) OR (line.RequisitionId IS NULL AND line.PositionId IS NULL))
ORDER BY (line.RequisitionId=@RequisitionId) DESC,line.LineNumber,line.Id LIMIT 1 FOR UPDATE", new { request.WorkOrderId, RequisitionId = request.Id }, transaction);
                    if (availableLine is not null)
                    {
                        request.WorkOrderLineNumber = availableLine.LineNumber;
                        workOrderLink = availableLine;
                    }
                    else
                    {
                        var lineNumber = await db.ExecuteScalarAsync<int>("SELECT COALESCE(MAX(LineNumber),0)+1 FROM recruitment_work_order_lines WHERE WorkOrderId=@WorkOrderId", new { request.WorkOrderId }, transaction);
                        var lineId = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_work_order_lines
(WorkOrderId,LineNumber,PositionName,PayBandLevelCode,NumberOfPositions,Location,Division,RequisitionId,PositionId,Status)
VALUES (@WorkOrderId,@LineNumber,@PositionName,'',@NumberOfPositions,@Location,@Division,NULL,NULL,'Open');
SELECT LAST_INSERT_ID();", new { request.WorkOrderId, LineNumber = lineNumber, PositionName = request.PositionTitle, NumberOfPositions = request.NumberOfOpenings, Location = request.JobLocation, Division = request.BusinessUnit }, transaction);
                        request.WorkOrderLineNumber = lineNumber;
                        workOrderLink = new WorkOrderLinkRow { Id = lineId, ClientId = clientId, LineNumber = lineNumber };
                    }
                }
            }
            if (workOrderLink is null || workOrderLink.ClientId != clientId)
            {
                await transaction.RollbackAsync();
                return (null, "The selected work order was not found for this client.");
            }
            if (workOrderLink.RequisitionId.HasValue && workOrderLink.RequisitionId.Value != request.Id)
            {
                await transaction.RollbackAsync();
                return (null, "The selected work-order line is already linked to another hiring request.");
            }
        }
        if (existing is not null)
        {
            await db.ExecuteAsync(UpdateSql, Payload(request, user, employee, clientId, existing.RfrNumber, existing.Id, existing.RequestDate), transaction);
            if (existing.Status == "Approved")
            {
                var snapshot = JsonSerializer.Serialize(request);
                await db.ExecuteAsync(@"UPDATE recruitment_open_positions SET
PositionCode=CASE WHEN @ExternalPositionCode<>'' THEN @ExternalPositionCode ELSE PositionCode END,
BranchId=@BranchId,BusinessUnit=@BusinessUnit,Department=@Department,CostCenter=@CostCenter,
PositionTitle=@PositionTitle,PositionCategory=@PositionCategory,EmploymentType=@EmploymentType,HiringType=@HiringType,
NumberOfPositions=@NumberOfOpenings,ApprovedPositions=@NumberOfOpenings,
RemainingPositions=GREATEST(0,@NumberOfOpenings-FilledPositions-CancelledPositions-OnHoldPositions),
TargetJoiningDate=@TargetJoiningDate,JobLocation=@JobLocation,Project=@Project,
BudgetAvailable=@BudgetAvailable,BudgetAmount=@BudgetAmount,SalaryMin=@SalaryMin,SalaryMax=@SalaryMax,
Currency=@Currency,HiringPriority=@HiringPriority,RequiredSkills=@RequiredSkills,PreferredSkills=@PreferredSkills,
ExperienceRange=@ExperienceRange,SnapshotJson=@Snapshot,UpdatedAt=UTC_TIMESTAMP()
WHERE RequisitionId=@Id", new
                {
                    Id = existing.Id,
                    ExternalPositionCode = request.ExternalPositionCode.Trim(),
                    request.BranchId,
                    request.BusinessUnit,
                    Department = string.IsNullOrWhiteSpace(request.Department) ? employee.Department : request.Department,
                    request.CostCenter,
                    request.PositionTitle,
                    request.PositionCategory,
                    request.EmploymentType,
                    request.HiringType,
                    request.NumberOfOpenings,
                    request.TargetJoiningDate,
                    request.JobLocation,
                    request.Project,
                    request.BudgetAvailable,
                    request.BudgetAmount,
                    request.SalaryMin,
                    request.SalaryMax,
                    request.Currency,
                    request.HiringPriority,
                    request.RequiredSkills,
                    request.PreferredSkills,
                    request.ExperienceRange,
                    Snapshot = snapshot,
                }, transaction);
            }
            await db.ExecuteAsync("UPDATE recruitment_work_order_lines SET RequisitionId=NULL WHERE RequisitionId=@Id AND (@LineId IS NULL OR Id<>@LineId)",
                new { Id = request.Id, LineId = workOrderLink?.Id }, transaction);
            if (workOrderLink is not null)
            {
                await db.ExecuteAsync(@"UPDATE recruitment_work_order_lines SET RequisitionId=@RequisitionId,
PositionId=COALESCE(@PositionId,PositionId),PositionName=@PositionName,NumberOfPositions=@NumberOfPositions,Location=@Location,Division=@Division WHERE Id=@Id",
                    new { RequisitionId = request.Id, PositionId = existing.OpenPositionId, PositionName = request.PositionTitle, NumberOfPositions = request.NumberOfOpenings, Location = request.JobLocation, Division = request.BusinessUnit, workOrderLink.Id }, transaction);
                var reuse = await RecruitmentCaseRepository.ReuseHiringJourneyAsync(db, transaction, request.Id,
                    request.WorkOrderId!.Value, workOrderLink.Id, existing.OpenPositionId, clientId, user.Id);
                if (reuse.Error.Length > 0) return (null, reuse.Error);
                await db.ExecuteAsync(@"UPDATE recruitment_position_pipeline_instances SET RequisitionId=@RequisitionId,
PositionId=COALESCE(@PositionId,PositionId) WHERE WorkOrderLineId=@LineId AND Status<>'Superseded'",
                    new { RequisitionId = request.Id, PositionId = existing.OpenPositionId, LineId = workOrderLink.Id }, transaction);
            }
            await AuditAsync(db, request.Id, existing.Status == "Approved" ? "Edit Approved" : "Edit", user.Id, request, transaction);
            try { await PrepareBudgetApprovalAsync(db, transaction, request.Id, clientId, request, user, existing, budgetChanged); }
            catch (InvalidOperationException exception) { return (null, exception.Message); }
            await transaction.CommitAsync();
            return (await GetAsync(request.Id, user), "");
        }
        var id = await db.ExecuteScalarAsync<long>(InsertSql + " SELECT LAST_INSERT_ID();", Payload(request, user, employee, clientId, newRfrNumber, 0, request.RequestDate?.Date ?? DateTime.Today), transaction);
        if (workOrderLink is not null)
        {
            await db.ExecuteAsync(@"UPDATE recruitment_work_order_lines SET RequisitionId=@RequisitionId,
PositionName=@PositionName,NumberOfPositions=@NumberOfPositions,Location=@Location,Division=@Division WHERE Id=@Id",
                new { RequisitionId = id, PositionName = request.PositionTitle, NumberOfPositions = request.NumberOfOpenings, Location = request.JobLocation, Division = request.BusinessUnit, workOrderLink.Id }, transaction);
            await db.ExecuteAsync("UPDATE recruitment_position_pipeline_instances SET RequisitionId=@RequisitionId WHERE WorkOrderLineId=@LineId",
                new { RequisitionId = id, LineId = workOrderLink.Id }, transaction);
        }
        await AuditAsync(db, id, "Create Draft", user.Id, request, transaction);
        try { await PrepareBudgetApprovalAsync(db, transaction, id, clientId, request, user, existing, budgetChanged); }
        catch (InvalidOperationException exception) { return (null, exception.Message); }
        await transaction.CommitAsync();
        return (await GetAsync(id, user), "");
    }

    internal static string ValidateWorkOrderReview(RecruitmentWorkOrderReview review, int clientId, AuthUser user, bool existingWorkOrder)
    {
        if (!user.Permissions.Contains("recruitment.manage", StringComparer.OrdinalIgnoreCase)
            && !user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase))
            return "Your role does not allow work order updates.";
        if (review.ClientId != clientId || (user.ClientId.HasValue && user.ClientId != clientId))
            return "The work order client must match the hiring request and your access.";
        var number = (review.WorkOrderNumber ?? "").Trim();
        if (existingWorkOrder && number.Length == 0) return "Work order number is required.";
        if (number.Length > 120) return "Work order number must be at most 120 characters.";
        if (review.ReceivedAtUtc == default) return "Work order received date is required.";
        if (review.Status is not ("Draft" or "Active" or "On Hold" or "Completed" or "Cancelled")) return "Select a valid work order status.";
        if (System.Text.Encoding.UTF8.GetByteCount(review.Remarks ?? "") > 65535) return "Work order internal note is too long.";
        review.WorkOrderNumber = number;
        review.Remarks ??= "";
        return "";
    }

    public async Task<(RecruitmentRequisition? Row, string Error)> SubmitAsync(long id, AuthUser user, WorkflowRepository workflows)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentRequisition>("SELECT * FROM recruitment_requisitions WHERE Id=@Id", new { Id = id });
        var canManage = user.Permissions.Contains("recruitment.manage", StringComparer.OrdinalIgnoreCase)
            || user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);
        if (row is null || !CanModify(row, user, canManage) || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, row.ClientId, row.JobLocation)) return (null, "Requisition not found.");
        if (row.Status is not ("Draft" or "Sent Back")) return (null, "Only draft or sent back requisitions can be submitted.");
        // The action hook is the administrator's switch for this approval route.
        // A configured workflow must not keep intercepting submissions after every
        // matching action rule has deliberately been disabled.
        var actionRuleEnabled = await workflows.IsActionRuleActiveAsync("RFR.SUBMIT");
        var workflowId = actionRuleEnabled ? await GetApprovalWorkflowIdAsync(db, row.ClientId, workflows) : null;
        var approvalEnabled = workflowId is not null;
        if (workflowId is not null)
        {
            var instance = await workflows.StartAsync(new StartWorkflowRequest { WorkflowId = workflowId.Value, ResourceType = "RecruitmentRequisition", ResourceId = id.ToString(), PayloadJson = JsonSerializer.Serialize(row) }, user.Id);
            if (instance is null) return (null, "The approval workflow could not resolve its first approver. Check the workflow stage and approver assignment, then submit again.");
            await db.ExecuteAsync("UPDATE recruitment_requisitions SET Status='Pending Approval',WorkflowInstanceId=@InstanceId,SubmittedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { InstanceId = instance.Id, Id = id });
        }
        else
        {
            await db.ExecuteAsync("UPDATE recruitment_requisitions SET Status='Approved',SubmittedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = id });
            await CreateOpenPositionAsync(id, user.Id);
        }
        await AuditAsync(db, id, "Submit", user.Id, new { row.RfrNumber, ApprovalEnabled = approvalEnabled, WorkflowId = workflowId });
        return (await GetAsync(id, user), "");
    }

    public async Task<bool> IsApprovalWorkflowEnabledAsync(int? requestedClientId, AuthUser user, WorkflowRepository workflows)
    {
        if (!await workflows.IsActionRuleActiveAsync("RFR.SUBMIT")) return false;
        var clientId = user.ClientId ?? requestedClientId;
        await using var db = Db();
        await db.OpenAsync();
        if (clientId.GetValueOrDefault() > 0)
            return await GetApprovalWorkflowIdAsync(db, clientId!.Value, workflows) is not null;

        return await db.ExecuteScalarAsync<int>(@"SELECT
(SELECT COUNT(*) FROM workflowmasters WHERE IsActive=TRUE AND (Code='RFR.SUBMIT' OR ResourceType='RecruitmentRequisition'))+
(SELECT COUNT(*) FROM recruitment_approval_mappings mapping
 JOIN workflowmasters workflow ON workflow.Id=mapping.WorkflowId AND workflow.IsActive=TRUE
 WHERE mapping.ProcessCode='RFR_APPROVAL' AND mapping.IsActive=TRUE AND mapping.WorkflowId>0)") > 0;
    }

    public async Task<(bool Ok, string Error)> WithdrawAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var affected = await db.ExecuteAsync("UPDATE recruitment_requisitions SET Status='Withdrawn',UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id AND RequestedByUserId=@UserId AND Status='Pending Approval'", new { Id = id, UserId = user.Id });
        if (affected == 0) return (false, "Only pending approval requisitions can be withdrawn.");
        await AuditAsync(db, id, "Withdraw", user.Id, new { id });
        return (true, "");
    }

    public async Task<(bool Ok, string Error)> DeleteDraftAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var draft = await db.QuerySingleOrDefaultAsync<RecruitmentRequisition>(
            "SELECT * FROM recruitment_requisitions WHERE Id=@Id AND RequestedByUserId=@UserId AND Status='Draft'", new { Id = id, UserId = user.Id });
        if (draft is null || !SelectedClientAccess.Allows(user, draft.ClientId)
            || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, draft.ClientId, draft.JobLocation))
            return (false, "Only your own draft requisitions in your permitted scope can be deleted.");
        var review = await RecruitmentDeletionReview.ReadDependenciesAsync("requisitions", id, draft.ClientId,
            sql => db.ExecuteScalarAsync<int>(sql, new { Id = id }));
        if (!review.CanDelete) return (false, review.Error);
        var affected = await db.ExecuteAsync("DELETE FROM recruitment_requisitions WHERE Id=@Id AND RequestedByUserId=@UserId AND Status='Draft'", new { Id = id, UserId = user.Id });
        if (affected == 0) return (false, "Only your own draft requisitions can be deleted.");
        await AuditAsync(db, id, "Delete Draft", user.Id, new { id });
        return (true, "");
    }

    public async Task<(bool Ok, string Error)> DeleteRequisitionAsAdminAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentRequisition>(
            "SELECT * FROM recruitment_requisitions WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)",
            new { Id = id, user.ClientId });
        if (row is null || !SelectedClientAccess.Allows(user, row.ClientId)) return (false, "Requisition was not found in your permitted client scope.");
        if (!await RecruitmentAccessScope.CanAccessLocationAsync(db, user, row.ClientId, row.JobLocation)) return (false, "Requisition was not found in your permitted location scope.");

        var openPositions = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_open_positions WHERE RequisitionId=@Id", new { Id = id });
        if (openPositions > 0) return (false, $"Delete the {openPositions} linked open position(s) first.");
        var jobDescriptions = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_job_description_versions WHERE RequisitionId=@Id", new { Id = id });
        if (jobDescriptions > 0) return (false, $"Delete the {jobDescriptions} linked job-description version(s) first.");

        await using var transaction = await db.BeginTransactionAsync();
        await WorkflowRepository.DeleteResourceTransactionsAsync(db, transaction, "RecruitmentRequisition", id);
        // Retire the deleted demand instead of turning its old line into new intake.
        await db.ExecuteAsync("UPDATE recruitment_work_order_lines SET RequisitionId=NULL,Status='Superseded' WHERE RequisitionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_position_pipeline_instances SET Status='Superseded',CompletedAtUtc=COALESCE(CompletedAtUtc,UTC_TIMESTAMP(6)) WHERE RequisitionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_requisition_documents WHERE RequisitionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_requisitions WHERE Id=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("INSERT INTO recruitment_audit (EntityType,EntityId,Action,NewValueJson,ChangedByUserId) VALUES ('RecruitmentRequisition',@Id,'Admin Delete',@Json,@UserId)",
            new { Id = id, Json = JsonSerializer.Serialize(new { row.RfrNumber, row.ClientId }), UserId = user.Id }, transaction);
        await transaction.CommitAsync();
        return (true, "");
    }

    public async Task SyncWorkflowStatusAsync(string resourceId, string status, int actorUserId)
    {
        if (!long.TryParse(resourceId, out var id)) return;
        await using var db = Db();
        await db.OpenAsync();
        var next = status == "Approved" ? "Approved" : status == "Rejected" ? "Rejected" : status == "Sent Back" ? "Sent Back" : "Pending Approval";
        await db.ExecuteAsync("UPDATE recruitment_requisitions SET Status=@Status,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Status = next, Id = id });
        await AuditAsync(db, id, $"Workflow {next}", actorUserId, new { status });
        if (next == "Approved") await CreateOpenPositionAsync(id, actorUserId);
    }

    public async Task<RecruitmentDashboard> DashboardAsync(AuthUser user, bool own, int? requestedClientId = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        var scopedClientId = user.ClientId ?? (requestedClientId is > 0 ? requestedClientId : null);
        if (RecruitmentAccessScope.IsRestricted(user) || SelectedClientAccess.IsSelected(user))
        {
            var scopedRequests = await db.QueryAsync<RecruitmentRequisition>(ListSql("WHERE (@ClientId IS NULL OR r.ClientId=@ClientId) ORDER BY r.UpdatedAt DESC"), new { ClientId = scopedClientId });
            var visibleRequests = await RecruitmentAccessScope.FilterAsync(db, user, scopedRequests, row => row.ClientId, row => row.JobLocation);
            if (own) visibleRequests = visibleRequests.Where(row => IsOwnRequisition(row, user)).ToList();
            var scopedPositions = await db.QueryAsync<RecruitmentOpenPosition>(OpenPositionSql("WHERE (@ClientId IS NULL OR p.ClientId=@ClientId) ORDER BY p.CreatedAt DESC"), new { ClientId = scopedClientId });
            var visiblePositions = await RecruitmentAccessScope.FilterAsync(db, user, scopedPositions, row => row.ClientId, row => row.JobLocation);
            if (own)
            {
                var ownedRequestIds = visibleRequests.Select(row => row.Id).ToHashSet();
                visiblePositions = visiblePositions.Where(row => ownedRequestIds.Contains(row.RequisitionId)).ToList();
            }
            return BuildScopedDashboard(visibleRequests, visiblePositions);
        }
        var filter = own ? "(RequesterUserId=@UserId OR RequestedByUserId=@UserId OR (@EmployeeId>0 AND RequestedByEmployeeId=@EmployeeId)) AND (@ClientId IS NULL OR ClientId=@ClientId)" : "(@ClientId IS NULL OR ClientId=@ClientId)";
        var rows = (await db.QueryAsync<StatusCount>($"SELECT Status,COUNT(*) Count FROM recruitment_requisitions WHERE {filter} GROUP BY Status", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId })).ToDictionary(x => x.Status, x => x.Count);
        var positionFilter = own
            ? $"p.RequisitionId IN (SELECT Id FROM recruitment_requisitions WHERE {filter})"
            : "(@ClientId IS NULL OR p.ClientId=@ClientId)";
        return new RecruitmentDashboard
        {
            Drafts = rows.GetValueOrDefault("Draft"),
            PendingApproval = rows.GetValueOrDefault("Pending Approval"),
            Approved = rows.GetValueOrDefault("Approved"),
            Rejected = rows.GetValueOrDefault("Rejected"),
            Returned = rows.GetValueOrDefault("Sent Back"),
            Withdrawn = rows.GetValueOrDefault("Withdrawn"),
            OpenPositions = await db.ExecuteScalarAsync<int>($"SELECT COALESCE(SUM(RemainingPositions),0) FROM recruitment_open_positions p WHERE {positionFilter} AND p.Status NOT IN ('Closed','Cancelled','Filled')", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            FilledPositions = await db.ExecuteScalarAsync<int>($"SELECT COALESCE(SUM(FilledPositions),0) FROM recruitment_open_positions p WHERE {positionFilter}", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            CancelledPositions = await db.ExecuteScalarAsync<int>($"SELECT COALESCE(SUM(CancelledPositions),0) FROM recruitment_open_positions p WHERE {positionFilter}", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            OnHoldPositions = await db.ExecuteScalarAsync<int>($"SELECT COALESCE(SUM(OnHoldPositions),0) FROM recruitment_open_positions p WHERE {positionFilter}", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            RemainingPositions = await db.ExecuteScalarAsync<int>($"SELECT COALESCE(SUM(RemainingPositions),0) FROM recruitment_open_positions p WHERE {positionFilter}", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            AverageApprovalHours = await db.ExecuteScalarAsync<decimal>($"SELECT COALESCE(AVG(TIMESTAMPDIFF(MINUTE,SubmittedAt,UpdatedAt))/60,0) FROM recruitment_requisitions WHERE {filter} AND Status='Approved' AND SubmittedAt IS NOT NULL", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            DepartmentWiseHiring = await db.QueryAsync<RecruitmentMetric>($"SELECT COALESCE(NULLIF(Department,''),'Not specified') Label, COALESCE(SUM(RemainingPositions),0) Value FROM recruitment_open_positions p WHERE {positionFilter} GROUP BY Department ORDER BY Value DESC LIMIT 8", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            CompanyWiseHiring = await db.QueryAsync<RecruitmentMetric>($"SELECT COALESCE(c.Name,'Not specified') Label, COALESCE(SUM(p.RemainingPositions),0) Value FROM recruitment_open_positions p LEFT JOIN clients c ON c.Id=p.ClientId WHERE {positionFilter} GROUP BY c.Name ORDER BY Value DESC LIMIT 8", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            PriorityWiseHiring = await db.QueryAsync<RecruitmentMetric>($"SELECT COALESCE(NULLIF(HiringPriority,''),'Normal') Label, COALESCE(SUM(RemainingPositions),0) Value FROM recruitment_open_positions p WHERE {positionFilter} GROUP BY HiringPriority ORDER BY Value DESC", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId }),
            UpcomingJoiningTargets = await db.QueryAsync<RecruitmentMetric>($"SELECT DATE_FORMAT(TargetJoiningDate,'%d-%m-%Y') Label, COALESCE(SUM(RemainingPositions),0) Value FROM recruitment_open_positions p WHERE {positionFilter} AND TargetJoiningDate IS NOT NULL AND TargetJoiningDate>=CURRENT_DATE GROUP BY TargetJoiningDate ORDER BY TargetJoiningDate LIMIT 8", new { UserId = user.Id, EmployeeId = user.EmployeeId, ClientId = scopedClientId })
        };
    }

    private static RecruitmentDashboard BuildScopedDashboard(IReadOnlyList<RecruitmentRequisition> requests, IReadOnlyList<RecruitmentOpenPosition> positions)
    {
        var approvedWithTimings = requests.Where(row => row.Status.Equals("Approved", StringComparison.OrdinalIgnoreCase) && row.SubmittedAt.HasValue).ToList();
        return new RecruitmentDashboard
        {
            Drafts = requests.Count(row => row.Status.Equals("Draft", StringComparison.OrdinalIgnoreCase)),
            PendingApproval = requests.Count(row => row.Status.Equals("Pending Approval", StringComparison.OrdinalIgnoreCase)),
            Approved = requests.Count(row => row.Status.Equals("Approved", StringComparison.OrdinalIgnoreCase)),
            Rejected = requests.Count(row => row.Status.Equals("Rejected", StringComparison.OrdinalIgnoreCase)),
            Returned = requests.Count(row => row.Status.Equals("Sent Back", StringComparison.OrdinalIgnoreCase)),
            Withdrawn = requests.Count(row => row.Status.Equals("Withdrawn", StringComparison.OrdinalIgnoreCase)),
            OpenPositions = positions.Where(row => row.Status is not ("Closed" or "Cancelled" or "Filled")).Sum(row => row.RemainingPositions),
            FilledPositions = positions.Sum(row => row.FilledPositions),
            CancelledPositions = positions.Sum(row => row.CancelledPositions),
            OnHoldPositions = positions.Sum(row => row.OnHoldPositions),
            RemainingPositions = positions.Sum(row => row.RemainingPositions),
            AverageApprovalHours = approvedWithTimings.Count == 0 ? 0 : Math.Round((decimal)approvedWithTimings.Average(row => (row.UpdatedAt - row.SubmittedAt!.Value).TotalHours), 2),
            DepartmentWiseHiring = positions.GroupBy(row => string.IsNullOrWhiteSpace(row.Department) ? "Not specified" : row.Department).Select(group => new RecruitmentMetric { Label = group.Key, Value = group.Sum(row => row.RemainingPositions) }).OrderByDescending(row => row.Value).Take(8),
            CompanyWiseHiring = positions.GroupBy(row => string.IsNullOrWhiteSpace(row.ClientName) ? "Not specified" : row.ClientName).Select(group => new RecruitmentMetric { Label = group.Key, Value = group.Sum(row => row.RemainingPositions) }).OrderByDescending(row => row.Value).Take(8),
            PriorityWiseHiring = positions.GroupBy(row => string.IsNullOrWhiteSpace(row.HiringPriority) ? "Normal" : row.HiringPriority).Select(group => new RecruitmentMetric { Label = group.Key, Value = group.Sum(row => row.RemainingPositions) }).OrderByDescending(row => row.Value),
            UpcomingJoiningTargets = positions.Where(row => row.TargetJoiningDate.HasValue && row.TargetJoiningDate.Value.Date >= DateTime.Today).GroupBy(row => row.TargetJoiningDate!.Value.Date).OrderBy(group => group.Key).Take(8).Select(group => new RecruitmentMetric { Label = group.Key.ToString("dd-MM-yyyy"), Value = group.Sum(row => row.RemainingPositions) })
        };
    }

    public async Task<IEnumerable<RecruitmentOpenPosition>> OpenPositionsAsync(AuthUser user, int? requestedClientId = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        var scopedClientId = user.ClientId ?? (requestedClientId is > 0 ? requestedClientId : null);
        var rows = await db.QueryAsync<RecruitmentOpenPosition>(OpenPositionSql("WHERE (@ClientId IS NULL OR p.ClientId=@ClientId) ORDER BY p.CreatedAt DESC"), new { ClientId = scopedClientId });
        var scoped = await RecruitmentAccessScope.FilterAsync(db, user, rows, row => row.ClientId, row => row.JobLocation);
        await RecruitmentHiringProgress.EnrichPositionsAsync(db, scoped, user);
        return scoped;
    }

    public async Task<List<RecruitmentOpenPosition>> PipelinePositionsAsync(AuthUser user, int? requestedClientId, int? workLocationId = null)
    {
        var clientId = user.ClientId ?? (requestedClientId is > 0 ? requestedClientId : null);
        await using var db = Db(); await db.OpenAsync();
        if (workLocationId is > 0 && (clientId is not > 0 || !await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db, user, clientId.Value, workLocationId)))
            return [];
        var rows = await db.QueryAsync<RecruitmentOpenPosition>(OpenPositionSql("WHERE (@ClientId IS NULL OR p.ClientId=@ClientId) ORDER BY p.CreatedAt DESC"), new { ClientId = clientId });
        var scoped = await RecruitmentAccessScope.FilterWorkLocationsAsync(db, user, rows, row => row.ClientId, row => row.BranchId > 0 ? row.BranchId : null);
        return workLocationId is > 0 ? scoped.Where(row => row.BranchId == workLocationId).ToList() : scoped;
    }

    public async Task<(bool Ok, string Error)> DeleteOpenPositionAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentOpenPosition>(
            "SELECT * FROM recruitment_open_positions WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)",
            new { Id = id, user.ClientId });
        if (row is null) return (false, "Open position was not found in your permitted client scope.");
        if (!await RecruitmentAccessScope.CanAccessLocationAsync(db, user, row.ClientId, row.JobLocation)) return (false, "Open position was not found in your permitted location scope.");

        var applications = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_applications WHERE PositionId=@Id", new { Id = id });
        if (applications > 0) return (false, $"Delete the {applications} linked application(s) first.");
        var postings = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_job_postings WHERE PositionId=@Id", new { Id = id });
        if (postings > 0) return (false, $"Delete the {postings} linked job posting(s) first.");
        var hiringCases = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_position_pipeline_instances WHERE PositionId=@Id", new { Id = id });
        if (hiringCases > 0) return (false, $"Delete the {hiringCases} linked live cumulative pipeline case(s) first.");
        var referrals = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_employee_referrals WHERE PositionId=@Id", new { Id = id });
        if (referrals > 0) return (false, $"This position has {referrals} employee referral(s) and must be retained for audit.");

        await using var transaction = await db.BeginTransactionAsync();
        await db.ExecuteAsync("DELETE FROM recruitment_position_pipeline_assignments WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_referral_campaigns WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_job_publications WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_partner_assignments WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_recruiter_assignments WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_position_checklist WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_position_notes WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_position_timeline WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_work_order_lines SET PositionId=NULL WHERE PositionId=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_requisitions SET OpenPositionId=NULL,Status='Approved',UpdatedAt=UTC_TIMESTAMP() WHERE Id=@RequisitionId", new { row.RequisitionId }, transaction);
        await db.ExecuteAsync("DELETE FROM recruitment_open_positions WHERE Id=@Id", new { Id = id }, transaction);
        await db.ExecuteAsync("INSERT INTO recruitment_audit (EntityType,EntityId,Action,NewValueJson,ChangedByUserId) VALUES ('RecruitmentOpenPosition',@Id,'Admin Delete',@Json,@UserId)",
            new { Id = id, Json = JsonSerializer.Serialize(new { row.PositionCode, row.ClientId }), UserId = user.Id }, transaction);
        await transaction.CommitAsync();
        return (true, "");
    }

    public async Task<IEnumerable<string>> MasterOptionsAsync(string masterType, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        return await MasterValuesAsync(db, user.ClientId ?? 0, masterType);
    }

    public async Task<RecruitmentOperationsOptions> OperationsOptionsAsync(AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var clientId = user.ClientId ?? 0;
        return new RecruitmentOperationsOptions
        {
            AllowMultipleRecruiters = true,
            EnableVendorHiring = false,
            EnableConsultantHiring = false,
            EnableInternalHiring = true,
            EnableReferralHiring = true,
            EnableDocumentVerification = true,
            Recruiters = await db.QueryAsync<AuthUser>(@"SELECT DISTINCT u.Id,u.Email,u.DisplayName,u.ClientId,u.EmployeeId,u.IsActive,u.MustChangePassword
FROM authusers u
LEFT JOIN authuserroles ur ON ur.UserId=u.Id
LEFT JOIN authroles r ON r.Id=ur.RoleId
LEFT JOIN authrolepermissions rp ON rp.RoleId=r.Id
LEFT JOIN authpermissions p ON p.Id=rp.PermissionId
WHERE u.IsActive=TRUE AND (@ClientId=0 OR u.ClientId IS NULL OR u.ClientId=@ClientId) AND (p.Code IN ('recruitment.manage','recruitment.position.manage') OR r.Code IN ('admin','hr_manager'))
ORDER BY u.DisplayName,u.Email", new { ClientId = clientId }),
            Vendors = [],
            Consultants = [],
            PositionStatuses = await MasterValuesAsync(db, clientId, "Position Status"),
            PublishingChannels = await MasterValuesAsync(db, clientId, "Publishing Channel"),
            AssignmentPriorities = await MasterValuesAsync(db, clientId, "Assignment Priority")
        };
    }

    public async Task<RecruitmentPositionDetail?> OpenPositionDetailAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var position = await db.QueryFirstOrDefaultAsync<RecruitmentOpenPosition>(OpenPositionSql("WHERE p.Id=@Id AND (@ClientId IS NULL OR p.ClientId=@ClientId)"), new { Id = id, ClientId = user.ClientId });
        if (position is null || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, position.ClientId, position.JobLocation)) return null;
        return new RecruitmentPositionDetail
        {
            Position = position,
            AllowMultipleRecruiters = true,
            EnableVendorHiring = false,
            EnableConsultantHiring = false,
            EnableInternalHiring = true,
            EnableReferralHiring = true,
            EnableDocumentVerification = true,
            Timeline = await db.QueryAsync<RecruitmentPositionTimeline>(@"SELECT t.*,COALESCE(u.DisplayName,u.Email,'System') ActorName FROM recruitment_position_timeline t LEFT JOIN authusers u ON u.Id=t.ActorUserId WHERE t.PositionId=@Id ORDER BY t.CreatedAt,t.Id", new { Id = id }),
            Notes = await db.QueryAsync<RecruitmentPositionNote>(@"SELECT n.*,COALESCE(u.DisplayName,u.Email,'') CreatedByName FROM recruitment_position_notes n LEFT JOIN authusers u ON u.Id=n.CreatedByUserId WHERE n.PositionId=@Id ORDER BY n.CreatedAt DESC,n.Id DESC", new { Id = id }),
            Checklist = await db.QueryAsync<RecruitmentPositionChecklistItem>("SELECT * FROM recruitment_position_checklist WHERE PositionId=@Id ORDER BY Mandatory DESC,Stage,ChecklistName", new { Id = id }),
            RecruiterAssignments = await db.QueryAsync<RecruitmentRecruiterAssignment>(@"SELECT a.*,COALESCE(pr.DisplayName,pr.Email,'') PrimaryRecruiterName,COALESCE(sr.DisplayName,sr.Email,'') SecondaryRecruiterName,COALESCE(byu.DisplayName,byu.Email,'') AssignedByName FROM recruitment_recruiter_assignments a LEFT JOIN authusers pr ON pr.Id=a.PrimaryRecruiterUserId LEFT JOIN authusers sr ON sr.Id=a.SecondaryRecruiterUserId LEFT JOIN authusers byu ON byu.Id=a.AssignedByUserId WHERE a.PositionId=@Id ORDER BY a.CreatedAt DESC,a.Id DESC", new { Id = id }),
            VendorAssignments = await PartnerAssignmentsAsync(db, id, "Vendor"),
            ConsultantAssignments = await PartnerAssignmentsAsync(db, id, "Consultant"),
            Publications = await db.QueryAsync<RecruitmentJobPublication>(@"SELECT p.*,COALESCE(u.DisplayName,u.Email,'') PublishedByName FROM recruitment_job_publications p LEFT JOIN authusers u ON u.Id=p.PublishedByUserId WHERE p.PositionId=@Id ORDER BY p.PublishingDate DESC,p.Id DESC", new { Id = id }),
            ReferralCampaigns = await db.QueryAsync<RecruitmentReferralCampaign>(@"SELECT c.*,COALESCE(u.DisplayName,u.Email,'') CreatedByName FROM recruitment_referral_campaigns c LEFT JOIN authusers u ON u.Id=c.CreatedByUserId WHERE c.PositionId=@Id ORDER BY c.CreatedAt DESC,c.Id DESC", new { Id = id })
        };
    }

    public async Task<(RecruitmentPositionDetail? Detail, string Error)> AssignRecruiterAsync(long id, SaveRecruiterAssignment request, AuthUser user, NotificationRepository notifications)
    {
        if (request.PrimaryRecruiterUserId <= 0) return (null, "Primary recruiter is required.");
        await using var db = Db();
        await db.OpenAsync();
        var position = await PositionForActionAsync(db, id, user);
        if (position is null) return (null, "Open position not found.");
        await db.ExecuteAsync("UPDATE recruitment_recruiter_assignments SET AssignmentStatus='Reassigned' WHERE PositionId=@Id AND AssignmentStatus='Active'", new { Id = id });
        await db.ExecuteAsync(@"INSERT INTO recruitment_recruiter_assignments (PositionId,PrimaryRecruiterUserId,SecondaryRecruiterUserId,AssignmentDate,AssignmentReason,AssignmentStatus,AssignedByUserId)
VALUES (@Id,@PrimaryRecruiterUserId,@SecondaryRecruiterUserId,UTC_TIMESTAMP(),@AssignmentReason,'Active',@UserId)", new { Id = id, request.PrimaryRecruiterUserId, request.SecondaryRecruiterUserId, request.AssignmentReason, UserId = user.Id });
        await db.ExecuteAsync("UPDATE recruitment_open_positions SET RecruiterUserId=@RecruiterUserId,Status='Recruiter Assigned',UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = id, RecruiterUserId = request.PrimaryRecruiterUserId });
        await AddTimelineAsync(db, id, "Recruiter Assigned", "Recruiter assigned", request.AssignmentReason, user.Id);
        await AuditPositionAsync(db, id, "Recruiter Assignment", user.Id, request);
        await NotifyAsync(notifications, "RECRUITMENT.RECRUITER_ASSIGNED", position, user, request);
        return (await OpenPositionDetailAsync(id, user), "");
    }

    public async Task<(RecruitmentPositionDetail? Detail, string Error)> AssignPartnerAsync(long id, string partnerType, SavePartnerAssignment request, AuthUser user, NotificationRepository notifications)
    {
        if (request.PartnerId <= 0) return (null, $"{partnerType} is required.");
        await using var db = Db();
        await db.OpenAsync();
        var position = await PositionForActionAsync(db, id, user);
        if (position is null) return (null, "Open position not found.");
        var setting = await GetSettingAsync(db, position.ClientId);
        if (partnerType.Equals("Vendor", StringComparison.OrdinalIgnoreCase) && setting?.EnableVendorHiring != true) return (null, "Vendor hiring is disabled for this client.");
        if (partnerType.Equals("Consultant", StringComparison.OrdinalIgnoreCase) && setting?.EnableConsultantHiring != true) return (null, "Consultant hiring is disabled for this client.");
        var exists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_partners WHERE Id=@PartnerId AND PartnerType=@PartnerType AND IsActive=TRUE", new { request.PartnerId, PartnerType = partnerType });
        if (exists == 0) return (null, $"{partnerType} is not active in Recruitment Administration.");
        await db.ExecuteAsync(@"INSERT INTO recruitment_partner_assignments (PositionId,PartnerType,PartnerId,AssignmentDate,Priority,DueDate,ExpectedProfiles,Status,Remarks,AssignedByUserId)
VALUES (@Id,@PartnerType,@PartnerId,UTC_TIMESTAMP(),@Priority,@DueDate,@ExpectedProfiles,'Assigned',@Remarks,@UserId)", new { Id = id, PartnerType = partnerType, request.PartnerId, request.Priority, request.DueDate, request.ExpectedProfiles, request.Remarks, UserId = user.Id });
        await AddTimelineAsync(db, id, $"{partnerType} Assigned", $"{partnerType} assigned", request.Remarks, user.Id);
        await AuditPositionAsync(db, id, $"{partnerType} Assignment", user.Id, request);
        await NotifyAsync(notifications, partnerType.Equals("Vendor", StringComparison.OrdinalIgnoreCase) ? "RECRUITMENT.VENDOR_ASSIGNED" : "RECRUITMENT.CONSULTANT_ASSIGNED", position, user, request);
        return (await OpenPositionDetailAsync(id, user), "");
    }

    public async Task<(RecruitmentPositionDetail? Detail, string Error)> PublishPositionAsync(long id, SaveJobPublication request, AuthUser user, NotificationRepository notifications)
    {
        if (string.IsNullOrWhiteSpace(request.Channel)) return (null, "Publishing channel is required.");
        await using var db = Db();
        await db.OpenAsync();
        var position = await PositionForActionAsync(db, id, user);
        if (position is null) return (null, "Open position not found.");
        await db.ExecuteAsync(@"INSERT INTO recruitment_job_publications (PositionId,Channel,PublishingDate,ExpiryDate,Status,Remarks,PublishedByUserId)
VALUES (@Id,@Channel,@PublishingDate,@ExpiryDate,@Status,@Remarks,@UserId)", new { Id = id, request.Channel, PublishingDate = request.PublishingDate ?? DateTime.Today, request.ExpiryDate, request.Status, request.Remarks, UserId = user.Id });
        await db.ExecuteAsync("UPDATE recruitment_open_positions SET Status=CASE WHEN Status='Open' THEN 'Published' ELSE Status END,PublishedAt=COALESCE(PublishedAt,UTC_TIMESTAMP()),UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = id });
        await AddTimelineAsync(db, id, "Published", $"Published on {request.Channel}", request.Remarks, user.Id);
        await AuditPositionAsync(db, id, "Job Publishing", user.Id, request);
        await NotifyAsync(notifications, "RECRUITMENT.POSITION_PUBLISHED", position, user, request);
        return (await OpenPositionDetailAsync(id, user), "");
    }

    public async Task<(RecruitmentPositionDetail? Detail, string Error)> CreateReferralCampaignAsync(long id, SaveReferralCampaign request, AuthUser user, NotificationRepository notifications)
    {
        if (string.IsNullOrWhiteSpace(request.CampaignName)) return (null, "Campaign name is required.");
        if (request.EndDate.Date < request.StartDate.Date) return (null, "Campaign end date cannot be before start date.");
        await using var db = Db();
        await db.OpenAsync();
        var position = await PositionForActionAsync(db, id, user);
        if (position is null) return (null, "Open position not found.");
        await db.ExecuteAsync(@"INSERT INTO recruitment_referral_campaigns (PositionId,CampaignName,StartDate,EndDate,ReferralReward,VisibilityCompany,VisibilityDepartment,VisibilityBusinessUnit,VisibilityLocation,VisibilityEmploymentType,Status,CreatedByUserId)
VALUES (@Id,@CampaignName,@StartDate,@EndDate,@ReferralReward,'',@VisibilityDepartment,@VisibilityBusinessUnit,@VisibilityLocation,@VisibilityEmploymentType,@Status,@UserId)", new { Id = id, request.CampaignName, request.StartDate, request.EndDate, request.ReferralReward, request.VisibilityDepartment, request.VisibilityBusinessUnit, request.VisibilityLocation, request.VisibilityEmploymentType, request.Status, UserId = user.Id });
        await AddTimelineAsync(db, id, "Referral Opened", "Referral campaign started", request.CampaignName, user.Id);
        await AuditPositionAsync(db, id, "Referral Campaign", user.Id, request);
        await NotifyAsync(notifications, "RECRUITMENT.REFERRAL_STARTED", position, user, request);
        return (await OpenPositionDetailAsync(id, user), "");
    }

    public async Task<IEnumerable<RecruitmentInternalOpening>> InternalOpeningsAsync(AuthUser user)
    {
        if (user.EmployeeId is null) return [];
        await using var db = Db();
        await db.OpenAsync();
        var employee = await db.QueryFirstOrDefaultAsync<EmployeeScope>(@"SELECT e.ClientId,e.Department,'' BusinessUnit,
COALESCE(w.Name,'') WorkLocation,'' EmploymentType
FROM employees e LEFT JOIN worklocations w ON w.Id=e.WorkLocationId
WHERE e.Id=@Id", new { Id = user.EmployeeId });
        if (employee is null) return [];
        return await db.QueryAsync<RecruitmentInternalOpening>(@"SELECT p.Id PositionId,p.PositionCode,p.PositionTitle,p.Department,p.JobLocation,p.EmploymentType,p.HiringType,p.ExperienceRange,p.RequiredSkills,p.TargetJoiningDate,c.CampaignName,c.ReferralReward,c.EndDate
FROM recruitment_open_positions p
JOIN recruitment_referral_campaigns c ON c.PositionId=p.Id AND c.Status='Open' AND CURRENT_DATE BETWEEN c.StartDate AND c.EndDate
WHERE p.ClientId=@ClientId AND p.Status NOT IN ('Closed','Cancelled','Filled')
  AND EXISTS (SELECT 1 FROM recruitment_job_publications pub WHERE pub.PositionId=p.Id AND pub.Status='Published' AND pub.Channel IN ('Internal Job Portal','Employee Referral'))
  AND (c.VisibilityDepartment='' OR c.VisibilityDepartment=@Department)
  AND (c.VisibilityBusinessUnit='' OR c.VisibilityBusinessUnit=@BusinessUnit)
  AND (c.VisibilityLocation='' OR c.VisibilityLocation=@WorkLocation)
  AND (c.VisibilityEmploymentType='' OR c.VisibilityEmploymentType=@EmploymentType)
ORDER BY c.EndDate,p.HiringPriority DESC,p.PositionTitle", employee);
    }

    public async Task<IEnumerable<RecruitmentEmployeeReferral>> MyReferralsAsync(AuthUser user)
    {
        if (user.EmployeeId is null) return [];
        await using var db = Db();
        await db.OpenAsync();
        return await db.QueryAsync<RecruitmentEmployeeReferral>(ReferralSql("WHERE r.ReferrerEmployeeId=@EmployeeId ORDER BY r.CreatedAt DESC"), new { EmployeeId = user.EmployeeId });
    }

    public async Task<(RecruitmentEmployeeReferral? Row, string Error)> SubmitReferralAsync(SaveEmployeeReferral request, AuthUser user, NotificationRepository notifications)
    {
        if (user.EmployeeId is null) return (null, "Employee profile is required.");
        if (string.IsNullOrWhiteSpace(request.CandidateName)) return (null, "Candidate name is required.");
        if (string.IsNullOrWhiteSpace(request.CandidateEmail) && string.IsNullOrWhiteSpace(request.CandidatePhone)) return (null, "Candidate email or phone is required so the referral can be linked to a talent profile.");
        await using var db = Db();
        await db.OpenAsync();
        var visible = (await InternalOpeningsAsync(user)).Any(x => x.PositionId == request.PositionId);
        if (!visible) return (null, "This opening is not available for referral.");
        var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_employee_referrals (PositionId,ReferrerEmployeeId,CandidateName,CandidateEmail,CandidatePhone,Relationship,Remarks,Status)
VALUES (@PositionId,@EmployeeId,@CandidateName,@CandidateEmail,@CandidatePhone,@Relationship,@Remarks,'Submitted');SELECT LAST_INSERT_ID();", new { request.PositionId, EmployeeId = user.EmployeeId.Value, request.CandidateName, request.CandidateEmail, request.CandidatePhone, request.Relationship, request.Remarks });
        await db.ExecuteAsync("UPDATE recruitment_open_positions SET CandidateCount=CandidateCount+1,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@PositionId", request);
        await AddTimelineAsync(db, request.PositionId, "Referral Submitted", $"Referral submitted: {request.CandidateName}", "", user.Id);
        var position = await db.QueryFirstAsync<RecruitmentOpenPosition>("SELECT * FROM recruitment_open_positions WHERE Id=@PositionId", request);
        await NotifyAsync(notifications, "RECRUITMENT.REFERRAL_SUBMITTED", position, user, request);
        return (await db.QueryFirstOrDefaultAsync<RecruitmentEmployeeReferral>(ReferralSql("WHERE r.Id=@Id"), new { Id = id }), "");
    }

    public async Task<(RecruitmentPositionDetail? Detail, string Error)> AddPositionNoteAsync(long id, SaveRecruitmentPositionNote request, AuthUser user)
    {
        if (string.IsNullOrWhiteSpace(request.NoteText)) return (null, "Note text is required.");
        await using var db = Db();
        await db.OpenAsync();
        var clientId = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_open_positions WHERE Id=@Id", new { Id = id });
        if (clientId is null || (user.ClientId is not null && user.ClientId != clientId)) return (null, "Open position not found.");
        await db.ExecuteAsync("INSERT INTO recruitment_position_notes (PositionId,NoteType,NoteText,CreatedByUserId) VALUES (@Id,@NoteType,@NoteText,@UserId)", new { Id = id, request.NoteType, request.NoteText, UserId = user.Id });
        await AddTimelineAsync(db, id, "Internal Note", "Internal note added", request.NoteType, user.Id);
        await AuditPositionAsync(db, id, "Internal Note", user.Id, request);
        return (await OpenPositionDetailAsync(id, user), "");
    }

    public async Task<(RecruitmentPositionDetail? Detail, string Error)> UpdatePositionStatusAsync(long id, UpdateRecruitmentPositionStatus request, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var position = await db.QueryFirstOrDefaultAsync<RecruitmentOpenPosition>("SELECT * FROM recruitment_open_positions WHERE Id=@Id", new { Id = id });
        if (position is null || (user.ClientId is not null && user.ClientId != position.ClientId)) return (null, "Open position not found.");
        if (!await ExistsMasterAsync(db, position.ClientId, "Position Status", request.Status)) return (null, "Selected position status is not configured in Dropdown Masters.");
        var remaining = Math.Max(0, position.ApprovedPositions - position.FilledPositions - position.CancelledPositions - position.OnHoldPositions);
        await db.ExecuteAsync("UPDATE recruitment_open_positions SET Status=@Status,RemainingPositions=@Remaining,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id", new { Id = id, request.Status, Remaining = remaining });
        await AddTimelineAsync(db, id, "Status Change", $"Status changed to {request.Status}", request.Comment, user.Id);
        await AuditPositionAsync(db, id, "Status Change", user.Id, request);
        return (await OpenPositionDetailAsync(id, user), "");
    }

    public async Task<object> TrailAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QueryFirstOrDefaultAsync<RecruitmentRequisition>("SELECT * FROM recruitment_requisitions WHERE Id=@Id", new { Id = id });
        if (row is null || !CanView(row, user)) return new { events = Array.Empty<object>() };
        var instance = await db.QueryFirstOrDefaultAsync<dynamic>("SELECT * FROM workflowinstances WHERE ResourceType='RecruitmentRequisition' AND ResourceId=@Id ORDER BY Id DESC LIMIT 1", new { Id = id.ToString() });
        if (instance is null) return new { resourceType = "RecruitmentRequisition", status = row.Status, events = Array.Empty<object>() };
        var events = await db.QueryAsync(@"SELECT h.Action,h.Comment,h.CreatedAt,COALESCE(u.DisplayName,'System') Actor,COALESCE(s.Name,'') StageName,FALSE IsPending FROM workflowhistory h LEFT JOIN authusers u ON u.Id=h.ActorUserId LEFT JOIN workflowtasks t ON t.Id=h.TaskId LEFT JOIN workflowstages s ON s.Id=t.StageId WHERE h.InstanceId=@Id ORDER BY h.CreatedAt", new { Id = (long)instance.Id });
        return new { instanceId = (long)instance.Id, workflowCode = "", workflowName = "", resourceType = "RecruitmentRequisition", matchScope = "", status = row.Status, createdAt = (DateTime)instance.CreatedAt, completedAt = instance.CompletedAt, events };
    }

    private async Task<long> CreateOpenPositionAsync(long requisitionId, int actorUserId)
    {
        await using var db = Db();
        await db.OpenAsync();
        var r = await db.QueryFirstAsync<RecruitmentRequisition>("SELECT * FROM recruitment_requisitions WHERE Id=@Id", new { Id = requisitionId });
        var existingId = await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_open_positions WHERE RequisitionId=@Id", new { Id = requisitionId });
        if (existingId is not null)
        {
            if (r.WorkOrderId is > 0 && r.WorkOrderLineNumber is > 0)
            {
                await using var repairTransaction = await db.BeginTransactionAsync();
                var linkedLine = await db.QueryFirstOrDefaultAsync<WorkOrderLinkRow>(@"SELECT line.Id,workOrder.ClientId,line.RequisitionId
FROM recruitment_work_order_lines line
JOIN recruitment_work_orders workOrder ON workOrder.Id=line.WorkOrderId
WHERE line.WorkOrderId=@WorkOrderId AND line.LineNumber=@WorkOrderLineNumber FOR UPDATE",
                    new { r.WorkOrderId, r.WorkOrderLineNumber }, repairTransaction);
                if (linkedLine is not null && linkedLine.ClientId == r.ClientId && linkedLine.RequisitionId == r.Id)
                {
                    await db.ExecuteAsync("UPDATE recruitment_work_order_lines SET PositionId=@PositionId WHERE Id=@Id",
                        new { PositionId = existingId.Value, linkedLine.Id }, repairTransaction);
                    await db.ExecuteAsync("UPDATE recruitment_position_pipeline_instances SET RequisitionId=@RequisitionId,PositionId=@PositionId WHERE WorkOrderLineId=@LineId",
                        new { RequisitionId = r.Id, PositionId = existingId.Value, LineId = linkedLine.Id }, repairTransaction);
                    await EnsurePositionPipelineAssignmentFromHiringCaseAsync(db, existingId.Value, linkedLine.Id, actorUserId, repairTransaction);
                }
                await repairTransaction.CommitAsync();
            }
            return existingId.Value;
        }
        var code = string.IsNullOrWhiteSpace(r.ExternalPositionCode)
            ? await NextPositionNumberAsync(db, r.ClientId)
            : r.ExternalPositionCode.Trim();
        var snapshot = JsonSerializer.Serialize(r);
        await using var transaction = await db.BeginTransactionAsync();
        WorkOrderLinkRow? workOrderLink = null;
        if (r.WorkOrderId is > 0 && r.WorkOrderLineNumber is > 0)
        {
            workOrderLink = await db.QueryFirstOrDefaultAsync<WorkOrderLinkRow>(@"SELECT line.Id,workOrder.ClientId,line.RequisitionId
FROM recruitment_work_order_lines line
JOIN recruitment_work_orders workOrder ON workOrder.Id=line.WorkOrderId
WHERE line.WorkOrderId=@WorkOrderId AND line.LineNumber=@WorkOrderLineNumber FOR UPDATE",
                new { r.WorkOrderId, r.WorkOrderLineNumber }, transaction);
            if (workOrderLink is null || workOrderLink.ClientId != r.ClientId || workOrderLink.RequisitionId != r.Id)
            {
                await transaction.RollbackAsync();
                throw new InvalidOperationException("The hiring request's linked work-order line is no longer valid for this client.");
            }
        }
        var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_open_positions (RequisitionId,PositionCode,ClientId,BranchId,BusinessUnit,Department,CostCenter,PositionTitle,PositionCategory,EmploymentType,HiringType,NumberOfPositions,ApprovedPositions,FilledPositions,CancelledPositions,OnHoldPositions,RemainingPositions,TargetJoiningDate,JobLocation,Project,BudgetAvailable,BudgetAmount,SalaryMin,SalaryMax,Currency,HiringPriority,RequiredSkills,PreferredSkills,ExperienceRange,Status,SnapshotJson)
VALUES (@Id,@Code,@ClientId,@BranchId,@BusinessUnit,@Department,@CostCenter,@PositionTitle,@PositionCategory,@EmploymentType,@HiringType,@NumberOfOpenings,@NumberOfOpenings,0,0,0,@NumberOfOpenings,@TargetJoiningDate,@JobLocation,@Project,@BudgetAvailable,@BudgetAmount,@SalaryMin,@SalaryMax,@Currency,@HiringPriority,@RequiredSkills,@PreferredSkills,@ExperienceRange,'Open',@Snapshot);
SELECT LAST_INSERT_ID();", new { r.Id, Code = code, r.ClientId, r.BranchId, r.BusinessUnit, r.Department, r.CostCenter, r.PositionTitle, r.PositionCategory, r.EmploymentType, r.HiringType, r.NumberOfOpenings, r.TargetJoiningDate, r.JobLocation, r.Project, r.BudgetAvailable, r.BudgetAmount, r.SalaryMin, r.SalaryMax, r.Currency, r.HiringPriority, r.RequiredSkills, r.PreferredSkills, r.ExperienceRange, Snapshot = snapshot }, transaction);
        await db.ExecuteAsync("UPDATE recruitment_requisitions SET OpenPositionId=@OpenPositionId WHERE Id=@Id", new { OpenPositionId = id, Id = requisitionId }, transaction);
        if (workOrderLink is not null)
        {
            await db.ExecuteAsync("UPDATE recruitment_work_order_lines SET RequisitionId=@RequisitionId,PositionId=@PositionId WHERE Id=@Id",
                new { RequisitionId = r.Id, PositionId = id, workOrderLink.Id }, transaction);
            await db.ExecuteAsync("UPDATE recruitment_position_pipeline_instances SET RequisitionId=@RequisitionId,PositionId=@PositionId WHERE WorkOrderLineId=@LineId",
                new { RequisitionId = r.Id, PositionId = id, LineId = workOrderLink.Id }, transaction);
            await EnsurePositionPipelineAssignmentFromHiringCaseAsync(db, id, workOrderLink.Id, actorUserId, transaction);
        }
        await transaction.CommitAsync();
        await AddTimelineAsync(db, id, "Created", "Open position created", $"Created from {r.RfrNumber}", actorUserId);
        await AddTimelineAsync(db, id, "Approved", "Requisition approved", r.RfrNumber, actorUserId);
        await ApplyRecruiterWorkloadAssignmentAsync(db, id, r.ClientId, actorUserId);
        await CreateChecklistSnapshotAsync(db, id, r);
        await AuditAsync(db, requisitionId, "Open Position Creation", actorUserId, new { openPositionId = id });
        await AuditPositionAsync(db, id, "Create", actorUserId, new { requisitionId, positionCode = code });
        return id;
    }

    private static async Task EnsurePositionPipelineAssignmentFromHiringCaseAsync(
        MySqlConnection db,
        long positionId,
        long workOrderLineId,
        int fallbackUserId,
        System.Data.IDbTransaction transaction)
    {
        var linkedCase = await db.QueryFirstOrDefaultAsync<LinkedHiringCasePipeline>(@"SELECT PipelineVersionId,StartedByUserId
FROM recruitment_position_pipeline_instances
WHERE WorkOrderLineId=@WorkOrderLineId
ORDER BY Id DESC LIMIT 1", new { WorkOrderLineId = workOrderLineId }, transaction);
        if (linkedCase is null) return;

        await db.ExecuteAsync(@"UPDATE recruitment_position_pipeline_assignments assignmentRow
JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=assignmentRow.PipelineVersionId AND versionRow.ScopeType IN ('Position','Hybrid')
SET assignmentRow.IsActive=FALSE
WHERE assignmentRow.PositionId=@PositionId AND assignmentRow.IsActive=TRUE AND assignmentRow.PipelineVersionId<>@PipelineVersionId",
            new { PositionId = positionId, linkedCase.PipelineVersionId }, transaction);
        await db.ExecuteAsync(@"INSERT INTO recruitment_position_pipeline_assignments
(PositionId,JobPostingId,PipelineVersionId,IsActive,AssignedByUserId)
SELECT @PositionId,NULL,@PipelineVersionId,TRUE,@AssignedByUserId FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM recruitment_position_pipeline_assignments
WHERE PositionId=@PositionId AND PipelineVersionId=@PipelineVersionId AND IsActive=TRUE)",
            new
            {
                PositionId = positionId,
                linkedCase.PipelineVersionId,
                AssignedByUserId = linkedCase.StartedByUserId > 0 ? linkedCase.StartedByUserId : fallbackUserId
            }, transaction);
    }

    internal static bool CanView(RecruitmentRequisition row, AuthUser user)
    {
        if (!SelectedClientAccess.Allows(user, row.ClientId)) return false;
        if (IsOwnRequisition(row, user)) return true;
        // Use the same administrator rule as the endpoint and approved editor.
        // Otherwise settings-only administrators cannot read back a saved row.
        return RecruitmentPermissions.CanViewRequisitions(user);
    }

    private static bool CanModify(RecruitmentRequisition row, AuthUser user, bool canManage)
    {
        if (user.ClientId is not null && user.ClientId != row.ClientId) return false;
        return canManage || IsOwnRequisition(row, user);
    }
    private static bool IsOwnRequisition(RecruitmentRequisition row, AuthUser user) => row.RequestedByUserId == user.Id
        || row.RequesterUserId == user.Id || (user.EmployeeId is > 0 && row.RequestedByEmployeeId == user.EmployeeId.Value);
    private static Task<bool> IsRequesterAllowedAsync(AuthUser user) => Task.FromResult(HasRecruitmentCreateAccess(user));

    public static bool HasRecruitmentAccess(AuthUser user) => RecruitmentPermissions.CanViewRequisitions(user);

    public static bool HasRecruitmentCreateAccess(AuthUser user) => RecruitmentPermissions.CanCreateRequisitions(user);

    private static Task<RecruitmentSettingRow?> GetSettingAsync(MySqlConnection db, int clientId) =>
        db.QueryFirstOrDefaultAsync<RecruitmentSettingRow>("SELECT * FROM recruitment_settings WHERE ClientId=@ClientId AND IsActive=TRUE ORDER BY Id DESC LIMIT 1", new { ClientId = clientId });

    private static async Task<int?> GetApprovalWorkflowIdAsync(MySqlConnection db, int clientId, WorkflowRepository workflows)
    {
        var configured = await workflows.GetDefaultIdForActivityAsync("RFR.SUBMIT", clientId)
            ?? await workflows.GetDefaultIdAsync("RecruitmentRequisition", clientId);
        return configured
            ?? await db.ExecuteScalarAsync<int?>("SELECT WorkflowId FROM recruitment_approval_mappings WHERE ClientId=@ClientId AND ProcessCode='RFR_APPROVAL' AND IsActive=TRUE AND WorkflowId>0 LIMIT 1", new { ClientId = clientId });
    }

    private static async Task<string> ValidateAsync(MySqlConnection db, SaveRecruitmentRequisition request, int clientId)
    {
        if (string.IsNullOrWhiteSpace(request.PositionTitle)) return "Position title is required.";
        if (string.IsNullOrWhiteSpace(request.Department)) return "Department is required.";
        if (request.NumberOfOpenings <= 0) return "Number of openings must be greater than zero.";
        if (request.IsReplacement && (request.ReplacementEmployeeId ?? 0) <= 0) return "Replacement employee is required for replacement hiring.";
        if (request.BranchId > 0 && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM worklocations WHERE Id=@Id AND ClientId=@ClientId AND IsActive=TRUE", new { Id = request.BranchId, ClientId = clientId }) == 0)
            return "Selected work location is not active for this client.";
        if (request.IsReplacement && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE Id=@Id AND ClientId=@ClientId AND IsActive=TRUE", new { Id = request.ReplacementEmployeeId, ClientId = clientId }) == 0)
            return "Replacement employee is not active for this client.";
        if (request.TargetJoiningDate is not null && request.TargetJoiningDate.Value.Date < DateTime.Today.AddDays(-1)) return "Target joining date cannot be in the past.";
        if (!string.IsNullOrWhiteSpace(request.HiringType) && !await ExistsMasterAsync(db, clientId, "Hiring Type", request.HiringType)) return "Selected hiring type is not active in Dropdown Masters.";
        if (!string.IsNullOrWhiteSpace(request.PositionCategory) && !await ExistsMasterAsync(db, clientId, "Position Category", request.PositionCategory)) return "Selected position category is not active in Dropdown Masters.";
        if (!string.IsNullOrWhiteSpace(request.ExperienceRange) && !await ExistsMasterAsync(db, clientId, "Experience Range", request.ExperienceRange)) return "Selected experience range is not active in Dropdown Masters.";
        if (!string.IsNullOrWhiteSpace(request.ExternalPositionCode))
        {
            var duplicate = await db.ExecuteScalarAsync<int>(@"SELECT
(SELECT COUNT(*) FROM recruitment_requisitions WHERE ClientId=@ClientId AND Id<>@Id AND UPPER(ExternalPositionCode)=UPPER(@Code))+
(SELECT COUNT(*) FROM recruitment_open_positions WHERE ClientId=@ClientId AND UPPER(PositionCode)=UPPER(@Code) AND RequisitionId<>@Id)",
                new { ClientId = clientId, Id = request.Id, Code = request.ExternalPositionCode.Trim() });
            if (duplicate > 0) return "External position code is already used by another position for this client.";
        }
        if (request.CtcFlexibilityPercent is < 0 or > 999.99m) return "Salary negotiation percentage must be between 0 and 999.99, or left blank.";
        if (request.NegotiationSlaExtensionMinutes is < 0 or > 525600) return "Negotiation SLA extension must be between 0 and 365 days.";
        return "";
    }

    private static async Task<bool> ExistsMasterAsync(MySqlConnection db, int clientId, string type, string value)
    {
        if (CentralDropdownTypes.Contains(type))
            return await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dropdownmasters WHERE Type=@Type AND Value=@Value AND IsActive=TRUE AND (ClientId=0 OR ClientId=@ClientId OR ClientId IS NULL)", new { Type = type, Value = value, ClientId = clientId }) > 0
                || await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_master_values WHERE MasterType=@Type AND Name=@Value AND IsActive=TRUE AND ClientId IN (0,@ClientId)", new { Type = type, Value = value, ClientId = clientId }) > 0;
        return await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_master_values WHERE MasterType=@Type AND Name=@Value AND IsActive=TRUE AND ClientId IN (0,@ClientId)", new { Type = type, Value = value, ClientId = clientId }) > 0;
    }
    internal static string ValidateBudgetAmount(SaveRecruitmentRequisition request)
    {
        // Standalone DECIMAL(18,2), not a Dropdown Masters value or foreign key.
        if (request.BudgetAmount < 0) return "Hiring budget cannot be negative.";
        if (request.BudgetAvailable && request.BudgetAmount == 0) return "Enter a hiring budget greater than zero when budget approval is required.";
        if (request.BudgetAmount > 9999999999999999.99m) return "Hiring budget exceeds the supported numeric limit (9999999999999999.99).";
        if (decimal.Round(request.BudgetAmount, 2) != request.BudgetAmount) return "Hiring budget can have at most two decimal places.";
        return "";
    }
    private static async Task<IEnumerable<string>> MasterValuesAsync(MySqlConnection db, int clientId, string type)
    {
        if (CentralDropdownTypes.Contains(type))
        {
            var values = await DropdownValuesAsync(db, clientId, type);
            if (values.Count > 0) return values;
        }
        return await db.QueryAsync<string>("SELECT Name FROM recruitment_master_values WHERE MasterType=@Type AND IsActive=TRUE AND ClientId IN (0,@ClientId) ORDER BY ClientId DESC,SortOrder,Name", new { Type = type, ClientId = clientId });
    }
    private static async Task<List<string>> DropdownValuesAsync(MySqlConnection db, int clientId, string type) => (await db.QueryAsync<string>("SELECT Value FROM dropdownmasters WHERE Type=@Type AND IsActive=TRUE AND (ClientId=0 OR ClientId=@ClientId OR ClientId IS NULL) ORDER BY Value", new { Type = type, ClientId = clientId })).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    private static async Task<List<string>> DropdownOrEmployeeValuesAsync(MySqlConnection db, int clientId, string type, string employeeColumn)
    {
        var values = await DropdownValuesAsync(db, clientId, type);
        var allowedColumns = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Department", "Designation", "Grade" };
        if (!allowedColumns.Contains(employeeColumn)) return values;
        var employeeValues = await db.QueryAsync<string>($"SELECT DISTINCT {employeeColumn} FROM employees WHERE ClientId=@ClientId AND IsActive=TRUE AND {employeeColumn}<>'' ORDER BY {employeeColumn}", new { ClientId = clientId });
        return values.Concat(employeeValues).Where(value => !string.IsNullOrWhiteSpace(value)).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(value => value).ToList();
    }
    internal static async Task<string> NextRfrNumberAsync(MySqlConnection db, int clientId)
    {
        var year = DateTime.UtcNow.Year;
        var code = await db.ExecuteScalarAsync<string>("SELECT COALESCE(Code,CONCAT('C',Id)) FROM clients WHERE Id=@ClientId", new { ClientId = clientId }) ?? $"C{clientId}";
        var prefix = $"RFR-{code}-{year}-";
        // Bootstrap from existing numbers, including gaps left by deleted drafts.
        // Match the number's year, not CreatedAt: backdated/imported rows must also count.
        var seed = await db.ExecuteScalarAsync<long>(@"SELECT COALESCE(MAX(CAST(SUBSTRING(RfrNumber,CHAR_LENGTH(@Prefix)+1) AS UNSIGNED)),0)
FROM recruitment_requisitions
WHERE LEFT(RfrNumber,CHAR_LENGTH(@Prefix))=@Prefix
AND SUBSTRING(RfrNumber,CHAR_LENGTH(@Prefix)+1) REGEXP '^[0-9]+$'", new { Prefix = prefix });
        // Allocate outside the draft transaction so rollback/deletion never reuses a number.
        // The unique client/series row serializes concurrent allocations; LAST_INSERT_ID
        // is connection-local and returns this caller's allocation even after another update.
        var next = await db.ExecuteScalarAsync<long>(@"INSERT INTO recruitment_number_sequences (ClientId,SeriesCode,LastNumber)
VALUES (@ClientId,@Series,@Seed)
ON DUPLICATE KEY UPDATE LastNumber=GREATEST(LastNumber,@Seed);
UPDATE recruitment_number_sequences SET LastNumber=LAST_INSERT_ID(LastNumber+1)
WHERE ClientId=@ClientId AND SeriesCode=@Series;
SELECT LAST_INSERT_ID();", new { ClientId = clientId, Series = $"RFR-{year}", Seed = seed });
        return $"{prefix}{next:D5}";
    }

    private static async Task<string> NextPositionNumberAsync(MySqlConnection db, int clientId)
    {
        var next = await db.ExecuteScalarAsync<int>(@"INSERT INTO recruitment_number_sequences (ClientId,SeriesCode,LastNumber) VALUES (@ClientId,'POS',0)
ON DUPLICATE KEY UPDATE LastNumber=LastNumber;
UPDATE recruitment_number_sequences SET LastNumber=LAST_INSERT_ID(LastNumber+1) WHERE ClientId=@ClientId AND SeriesCode='POS';
SELECT LAST_INSERT_ID();", new { ClientId = clientId });
        var code = await db.ExecuteScalarAsync<string>("SELECT COALESCE(Code,CONCAT('C',Id)) FROM clients WHERE Id=@ClientId", new { ClientId = clientId }) ?? $"C{clientId}";
        return $"POS-{code}-{next:D6}";
    }

    private static async Task CreateChecklistSnapshotAsync(MySqlConnection db, long positionId, RecruitmentRequisition r)
    {
        var rows = await db.QueryAsync<RecruitmentDocumentChecklist>(@"SELECT * FROM recruitment_document_checklist WHERE IsActive=TRUE AND (ClientId=@ClientId OR ClientId=0) AND (HiringType='' OR HiringType=@HiringType) ORDER BY ClientId DESC,Mandatory DESC,Stage,DocumentName", new { r.ClientId, r.HiringType });
        foreach (var row in rows.GroupBy(x => $"{x.Stage}|{x.DocumentName}", StringComparer.OrdinalIgnoreCase).Select(g => g.First()))
            await db.ExecuteAsync(@"INSERT INTO recruitment_position_checklist (PositionId,ChecklistName,Stage,Mandatory,IsCompleted) VALUES (@PositionId,@ChecklistName,@Stage,@Mandatory,FALSE)
ON DUPLICATE KEY UPDATE Mandatory=VALUES(Mandatory),Stage=VALUES(Stage)", new { PositionId = positionId, ChecklistName = row.DocumentName, row.Stage, row.Mandatory });
    }

    private static async Task ApplyRecruiterWorkloadAssignmentAsync(MySqlConnection db, long positionId, int clientId, int actorUserId)
    {
        var recruiter = await db.QueryFirstOrDefaultAsync<RecruiterWorkloadRow>(@"SELECT
    u.Id RecruiterUserId,
    COALESCE(NULLIF(u.DisplayName,''),u.Email) RecruiterName,
    COUNT(DISTINCT openPosition.Id) ActiveOpenPositions
FROM authusers u
LEFT JOIN authuserroles userRole ON userRole.UserId=u.Id
LEFT JOIN authroles roleRow ON roleRow.Id=userRole.RoleId
LEFT JOIN authrolepermissions rolePermission ON rolePermission.RoleId=roleRow.Id
LEFT JOIN authpermissions permissionRow ON permissionRow.Id=rolePermission.PermissionId
LEFT JOIN recruitment_open_positions openPosition
  ON openPosition.RecruiterUserId=u.Id
 AND openPosition.Status NOT IN ('Filled','Cancelled','Closed')
WHERE u.IsActive=TRUE
  AND (u.ClientId=@ClientId OR u.ClientId IS NULL)
  AND (permissionRow.Code IN ('recruitment.manage','recruitment.position.manage','recruitment.assign.recruiter') OR roleRow.Code IN ('admin','hr_manager'))
GROUP BY u.Id,u.DisplayName,u.Email,u.ClientId
ORDER BY CASE WHEN u.ClientId=@ClientId THEN 0 ELSE 1 END,ActiveOpenPositions,u.Id
LIMIT 1", new { ClientId = clientId });
        if (recruiter is null) return;

        const string reason = "Automatically assigned by active recruiter workload.";
        await db.ExecuteAsync(@"INSERT INTO recruitment_recruiter_assignments (PositionId,PrimaryRecruiterUserId,SecondaryRecruiterUserId,AssignmentDate,AssignmentReason,AssignmentStatus,AssignedByUserId)
VALUES (@PositionId,@RecruiterUserId,0,UTC_TIMESTAMP(),@Reason,'Active',@ActorUserId)", new { PositionId = positionId, recruiter.RecruiterUserId, Reason = reason, ActorUserId = actorUserId });
        await db.ExecuteAsync("UPDATE recruitment_open_positions SET RecruiterUserId=@RecruiterUserId,Status='Recruiter Assigned',UpdatedAt=UTC_TIMESTAMP() WHERE Id=@PositionId", new { PositionId = positionId, recruiter.RecruiterUserId });
        await AddTimelineAsync(db, positionId, "Recruiter Assigned", "Recruiter auto-assigned", $"{recruiter.RecruiterName} · {recruiter.ActiveOpenPositions} active position(s) before assignment", actorUserId);
        await AuditPositionAsync(db, positionId, "Auto Recruiter Assignment", actorUserId, new { strategy = "Least active positions", recruiter.RecruiterUserId, recruiter.ActiveOpenPositions, clientId });
    }

    private static Task AddTimelineAsync(MySqlConnection db, long positionId, string eventType, string title, string details, int? actorUserId) =>
        db.ExecuteAsync("INSERT INTO recruitment_position_timeline (PositionId,EventType,EventTitle,EventDetails,ActorUserId) VALUES (@PositionId,@EventType,@Title,@Details,@ActorUserId)", new { PositionId = positionId, EventType = eventType, Title = title, Details = details, ActorUserId = actorUserId });

    private static Task AuditPositionAsync(MySqlConnection db, long id, string action, int userId, object payload) =>
        db.ExecuteAsync("INSERT INTO recruitment_audit (EntityType,EntityId,Action,NewValueJson,ChangedByUserId) VALUES ('RecruitmentOpenPosition',@Id,@Action,@Json,@UserId)", new { Id = id, Action = action, Json = JsonSerializer.Serialize(payload), UserId = userId });

    private static async Task<RecruitmentOpenPosition?> PositionForActionAsync(MySqlConnection db, long id, AuthUser user)
    {
        var position = await db.QueryFirstOrDefaultAsync<RecruitmentOpenPosition>("SELECT * FROM recruitment_open_positions WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)", new { Id = id, ClientId = user.ClientId });
        return position is not null && await RecruitmentAccessScope.CanAccessLocationAsync(db, user, position.ClientId, position.JobLocation) ? position : null;
    }

    private static async Task<IEnumerable<RecruitmentPartnerAssignment>> PartnerAssignmentsAsync(MySqlConnection db, long positionId, string partnerType) =>
        await db.QueryAsync<RecruitmentPartnerAssignment>(@"SELECT a.*,COALESCE(p.Name,'') PartnerName,COALESCE(u.DisplayName,u.Email,'') AssignedByName
FROM recruitment_partner_assignments a
LEFT JOIN recruitment_partners p ON p.Id=a.PartnerId
LEFT JOIN authusers u ON u.Id=a.AssignedByUserId
WHERE a.PositionId=@PositionId AND a.PartnerType=@PartnerType
ORDER BY a.CreatedAt DESC,a.Id DESC", new { PositionId = positionId, PartnerType = partnerType });

    private static Task NotifyAsync(NotificationRepository notifications, string eventCode, RecruitmentOpenPosition position, AuthUser user, object payload) =>
        notifications.PublishEventAsync(new NotificationEvent
        {
            EventCode = eventCode,
            ResourceType = "RecruitmentOpenPosition",
            ResourceId = position.Id.ToString(),
            ClientId = position.ClientId,
            ActorUserId = user.Id,
            ActorName = user.DisplayName,
            ActorEmail = user.Email,
            PayloadJson = JsonSerializer.Serialize(new { position, payload })
        });

    internal async Task PrepareBudgetApprovalAsync(MySqlConnection db, MySqlTransaction tx, long id, int clientId,
        SaveRecruitmentRequisition request, AuthUser user, RecruitmentRequisition? existing, bool changed)
    {
        if (!changed && request.BudgetAvailable) return;
        var supersededWorkflow = await db.ExecuteScalarAsync<long?>("SELECT BudgetApprovalWorkflowInstanceId FROM recruitment_requisitions WHERE Id=@Id FOR UPDATE", new { Id = id }, tx);
        if (supersededWorkflow is > 0)
        {
            await db.ExecuteAsync(@"UPDATE workflowinstances SET Status='Cancelled',CompletedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND Status='Pending'; UPDATE workflowtasks SET Status='Cancelled',ActionedAt=UTC_TIMESTAMP()
WHERE InstanceId=@Id AND Status='Pending'", new { Id = supersededWorkflow }, tx);
        }
        if (!request.BudgetAvailable)
        {
            await db.ExecuteAsync("UPDATE recruitment_requisitions SET BudgetApproverUserId=NULL,BudgetApprovalWorkflowInstanceId=NULL,BudgetApprovalStatus='' WHERE Id=@Id", new { Id = id }, tx);
            return;
        }
        var code = $"RECRUITMENT_BUDGET_{clientId}_{request.BudgetApproverUserId}";
        await db.ExecuteAsync(@"INSERT INTO workflowmasters (ClientId,Code,Name,ResourceType,IsActive)
VALUES (@ClientId,@Code,'Hiring budget approval','RecruitmentBudget',TRUE)
ON DUPLICATE KEY UPDATE Id=Id", new { ClientId = clientId, Code = code }, tx);
        var workflowId = await db.ExecuteScalarAsync<int>("SELECT Id FROM workflowmasters WHERE ClientId=@ClientId AND Code=@Code FOR UPDATE", new { ClientId = clientId, Code = code }, tx);
        await db.ExecuteAsync(@"INSERT IGNORE INTO workflowstages (WorkflowId,StageOrder,Name,ApproverType,ApproverUserId)
VALUES (@Id,1,'Approve hiring budget','Specific User',@ApproverId)", new { Id = workflowId, ApproverId = request.BudgetApproverUserId }, tx);
        var stages = (await db.QueryAsync<WorkflowStage>("SELECT * FROM workflowstages WHERE WorkflowId=@Id", new { Id = workflowId }, tx)).ToList();
        if (stages.Count != 1 || stages[0].ApproverUserId != request.BudgetApproverUserId || stages[0].ApproverType != "Specific User")
            throw new InvalidOperationException("The budget workflow was changed and no longer matches the selected approver. Restore its single assigned approval stage before submitting.");
        var instance = await new WorkflowRepository(configuration).StartInTransactionAsync(db, tx, new StartWorkflowRequest
        {
            WorkflowId = workflowId, ResourceType = "RecruitmentBudget", ResourceId = id.ToString(),
            PayloadJson = JsonSerializer.Serialize(new { RequisitionId = id, request.PositionTitle, request.BudgetAmount, request.Currency, request.NumberOfOpenings, request.BudgetApproverUserId })
        }, user.Id);
        if (instance is null) throw new InvalidOperationException("Budget approval could not start. Check the selected approver and workflow configuration.");
        await db.ExecuteAsync(@"UPDATE recruitment_requisitions SET BudgetApproverUserId=@ApproverId,
BudgetApprovalWorkflowInstanceId=@InstanceId,BudgetApprovalStatus='Pending' WHERE Id=@Id",
            new { Id = id, ApproverId = request.BudgetApproverUserId, InstanceId = instance.Id }, tx);
    }

    public async Task SyncBudgetApprovalAsync(long requisitionId, long workflowInstanceId, string status)
    {
        if (status is not ("Approved" or "Rejected" or "Sent Back")) return;
        await using var db = Db(); await db.OpenAsync();
        // A delayed callback from an earlier budget cannot approve a replacement budget.
        await db.ExecuteAsync(@"UPDATE recruitment_requisitions SET BudgetApprovalStatus=@Status,UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND BudgetApprovalWorkflowInstanceId=@InstanceId AND BudgetApprovalStatus='Pending'",
            new { Id = requisitionId, InstanceId = workflowInstanceId, Status = status });
    }

    // Selected-client accounts belong only to their explicit assignments; an unlinked
    // central account must never appear merely because its ClientId is NULL.
    private const string BudgetApproverClientPredicate = @"u.IsActive=TRUE AND (
        (COALESCE(u.ClientAccessMode,'Legacy')='Selected' AND EXISTS (
            SELECT 1 FROM authuser_clients uc WHERE uc.UserId=u.Id AND uc.ClientId=@ClientId))
        OR (COALESCE(u.ClientAccessMode,'Legacy')<>'Selected' AND u.ClientId=@ClientId))";

    public async Task<IEnumerable<WorkflowApprover>> GetBudgetApproversAsync(int clientId, AuthUser user)
    {
        if (!RecruitmentPermissions.CanCreateRequisitions(user) || !SelectedClientAccess.Allows(user, clientId)
            || user.ClientId is > 0 && user.ClientId != clientId)
            throw new UnauthorizedAccessException("The client is outside your hiring request scope.");
        await using var db = Db(); await db.OpenAsync();
        return await db.QueryAsync<WorkflowApprover>("SELECT u.Id,u.DisplayName,u.Email FROM authusers u WHERE "
            + BudgetApproverClientPredicate + " ORDER BY u.DisplayName,u.Id", new { ClientId = clientId });
    }

    private static object Payload(SaveRecruitmentRequisition request, AuthUser user, RequesterRow employee, int clientId, string number, long id, DateTime requestDate) => new
    {
        Id = id,
        RfrNumber = number,
        RequestDate = request.RequestDate?.Date ?? requestDate.Date,
        RequestedByEmployeeId = employee.Id,
        RequestedByUserId = user.Id,
        request.RequesterUserId,
        ClientId = clientId,
        request.BranchId,
        request.BusinessUnit,
        Department = string.IsNullOrWhiteSpace(request.Department) ? employee.Department : request.Department,
        request.CostCenter,
        request.PositionTitle,
        request.PositionCategory,
        request.EmploymentType,
        request.HiringType,
        request.NumberOfOpenings,
        request.IsReplacement,
        request.ReplacementEmployeeId,
        request.TargetJoiningDate,
        request.JobLocation,
        request.WorkMode,
        ClientProjectId = (int?)null,
        request.Project,
        request.BudgetAvailable,
        request.BudgetAmount,
        request.HiringPriority,
        request.BusinessJustification,
        request.ReasonForHiring,
        request.ExperienceRange,
        request.Qualification,
        request.RequiredSkills,
        request.PreferredSkills,
        request.Certifications,
        request.Languages,
        request.SalaryMin,
        request.SalaryMax,
        request.Currency,
        request.Benefits,
        ExternalPositionCode = request.ExternalPositionCode.Trim(),
        SourceType = request.SourceType.Trim(),
        SourceReference = request.SourceReference.Trim(),
        SourceDocumentName = request.SourceDocumentName.Trim(),
        request.SourceDocumentDate,
        SourceAuthority = request.SourceAuthority.Trim(),
        ExternalApprovalStatus = request.ExternalApprovalStatus.Trim(),
        request.CtcFlexibilityPercent,
        request.NegotiationSlaExtensionMinutes,
        SourceNotes = request.SourceNotes.Trim(),
        SourceParsedJson = ValidJsonOrEmpty(request.SourceParsedJson),
        request.WorkOrderId,
        request.WorkOrderLineNumber
    };

    private const string InsertSql = @"INSERT INTO recruitment_requisitions (RfrNumber,RequestDate,RequestedByEmployeeId,RequestedByUserId,RequesterUserId,ClientId,BranchId,BusinessUnit,Department,CostCenter,PositionTitle,PositionCategory,EmploymentType,HiringType,NumberOfOpenings,IsReplacement,ReplacementEmployeeId,TargetJoiningDate,JobLocation,WorkMode,ClientProjectId,Project,BudgetAvailable,BudgetAmount,HiringPriority,BusinessJustification,ReasonForHiring,ExperienceRange,Qualification,RequiredSkills,PreferredSkills,Certifications,Languages,SalaryMin,SalaryMax,Currency,Benefits,ExternalPositionCode,SourceType,SourceReference,SourceDocumentName,SourceDocumentDate,SourceAuthority,ExternalApprovalStatus,CtcFlexibilityPercent,NegotiationSlaExtensionMinutes,SourceNotes,SourceParsedJson,WorkOrderId,WorkOrderLineNumber)
VALUES (@RfrNumber,@RequestDate,@RequestedByEmployeeId,@RequestedByUserId,@RequesterUserId,@ClientId,@BranchId,@BusinessUnit,@Department,@CostCenter,@PositionTitle,@PositionCategory,@EmploymentType,@HiringType,@NumberOfOpenings,@IsReplacement,@ReplacementEmployeeId,@TargetJoiningDate,@JobLocation,@WorkMode,@ClientProjectId,@Project,@BudgetAvailable,@BudgetAmount,@HiringPriority,@BusinessJustification,@ReasonForHiring,@ExperienceRange,@Qualification,@RequiredSkills,@PreferredSkills,@Certifications,@Languages,@SalaryMin,@SalaryMax,@Currency,@Benefits,@ExternalPositionCode,@SourceType,@SourceReference,@SourceDocumentName,@SourceDocumentDate,@SourceAuthority,@ExternalApprovalStatus,@CtcFlexibilityPercent,@NegotiationSlaExtensionMinutes,@SourceNotes,@SourceParsedJson,@WorkOrderId,@WorkOrderLineNumber);";
    private const string UpdateSql = @"UPDATE recruitment_requisitions SET RequestDate=@RequestDate,BranchId=@BranchId,BusinessUnit=@BusinessUnit,Department=@Department,CostCenter=@CostCenter,PositionTitle=@PositionTitle,PositionCategory=@PositionCategory,EmploymentType=@EmploymentType,HiringType=@HiringType,NumberOfOpenings=@NumberOfOpenings,IsReplacement=@IsReplacement,ReplacementEmployeeId=@ReplacementEmployeeId,TargetJoiningDate=@TargetJoiningDate,JobLocation=@JobLocation,WorkMode=@WorkMode,ClientProjectId=@ClientProjectId,Project=@Project,BudgetAvailable=@BudgetAvailable,BudgetAmount=@BudgetAmount,HiringPriority=@HiringPriority,BusinessJustification=@BusinessJustification,ReasonForHiring=@ReasonForHiring,ExperienceRange=@ExperienceRange,Qualification=@Qualification,RequiredSkills=@RequiredSkills,PreferredSkills=@PreferredSkills,Certifications=@Certifications,Languages=@Languages,SalaryMin=@SalaryMin,SalaryMax=@SalaryMax,Currency=@Currency,Benefits=@Benefits,ExternalPositionCode=@ExternalPositionCode,SourceType=@SourceType,SourceReference=@SourceReference,SourceDocumentName=@SourceDocumentName,SourceDocumentDate=@SourceDocumentDate,SourceAuthority=@SourceAuthority,ExternalApprovalStatus=@ExternalApprovalStatus,CtcFlexibilityPercent=@CtcFlexibilityPercent,NegotiationSlaExtensionMinutes=@NegotiationSlaExtensionMinutes,SourceNotes=@SourceNotes,SourceParsedJson=@SourceParsedJson,WorkOrderId=@WorkOrderId,WorkOrderLineNumber=@WorkOrderLineNumber,UpdatedAt=UTC_TIMESTAMP() WHERE Id=@Id";

    private static string ValidJsonOrEmpty(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return "{}";
        try { using var _ = JsonDocument.Parse(value); return value; }
        catch { return "{}"; }
    }
    private static string ListSql(string where) => $@"SELECT r.*,c.Name ClientName,COALESCE(w.Name,'') BranchName,COALESCE(NULLIF(requesterUser.DisplayName,''),NULLIF(requesterUser.Email,''),CONCAT(requester.FirstName,' ',COALESCE(requester.LastName,'')),'') RequestedByName,CONCAT(repl.FirstName,' ',COALESCE(repl.LastName,'')) ReplacementEmployeeName,
EXISTS(SELECT 1 FROM recruitment_open_positions linkedPosition WHERE linkedPosition.RequisitionId=r.Id) HasLinkedOpenPosition,
EXISTS(SELECT 1 FROM recruitment_job_description_versions linkedJd WHERE linkedJd.RequisitionId=r.Id) HasLinkedJobDescription,
(SELECT jd.Id FROM recruitment_job_description_versions jd WHERE jd.RequisitionId=r.Id ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1) LatestJobDescriptionVersionId,
(SELECT jd.VersionNumber FROM recruitment_job_description_versions jd WHERE jd.RequisitionId=r.Id ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1) LatestJobDescriptionVersionNumber,
COALESCE((SELECT jd.Status FROM recruitment_job_description_versions jd WHERE jd.RequisitionId=r.Id ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1),'Not Started') JobDescriptionStatus,
COALESCE((SELECT stageRow.Name FROM workflowtasks taskRow JOIN workflowstages stageRow ON stageRow.Id=taskRow.StageId WHERE taskRow.InstanceId=r.WorkflowInstanceId AND taskRow.Status='Pending' ORDER BY taskRow.Id DESC LIMIT 1),'') ApprovalStageName,
COALESCE((SELECT COALESCE(NULLIF(userRow.DisplayName,''),userRow.Email) FROM workflowtasks taskRow LEFT JOIN authusers userRow ON userRow.Id=taskRow.ApproverUserId WHERE taskRow.InstanceId=r.WorkflowInstanceId AND taskRow.Status='Pending' ORDER BY taskRow.Id DESC LIMIT 1),'') PendingApproverName,
(SELECT hiringCase.Id FROM recruitment_position_pipeline_instances hiringCase WHERE hiringCase.RequisitionId=r.Id ORDER BY hiringCase.Id DESC LIMIT 1) HiringCaseId,
COALESCE(
 (SELECT hiringCase.PipelineVersionId FROM recruitment_position_pipeline_instances hiringCase WHERE hiringCase.RequisitionId=r.Id ORDER BY hiringCase.Id DESC LIMIT 1),
 (SELECT versionRow.Id FROM recruitment_pipeline_versions versionRow JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
  WHERE definition.ClientId=r.ClientId AND versionRow.Status='Published' AND versionRow.ScopeType IN ('Position','Hybrid')
    AND EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=r.Id)
    AND (SELECT COUNT(*) FROM recruitment_pipeline_versions publishedVersion JOIN recruitment_pipeline_definitions publishedDefinition ON publishedDefinition.Id=publishedVersion.PipelineDefinitionId
         WHERE publishedDefinition.ClientId=r.ClientId AND publishedVersion.Status='Published' AND publishedVersion.ScopeType IN ('Position','Hybrid'))=1
  LIMIT 1)
) PipelineVersionId,
COALESCE(
 (SELECT currentStage.PipelineStageId FROM recruitment_position_pipeline_instances hiringCase JOIN recruitment_position_stage_instances currentStage ON currentStage.Id=hiringCase.CurrentStageInstanceId WHERE hiringCase.RequisitionId=r.Id ORDER BY hiringCase.Id DESC LIMIT 1),
 (SELECT initialStage.Id FROM recruitment_pipeline_stages initialStage JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=initialStage.PipelineVersionId JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
  WHERE definition.ClientId=r.ClientId AND versionRow.Status='Published' AND versionRow.ScopeType IN ('Position','Hybrid') AND initialStage.CardScope='Position' AND initialStage.IsInitial=TRUE AND initialStage.IsActive=TRUE
    AND EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=r.Id)
    AND (SELECT COUNT(*) FROM recruitment_pipeline_versions publishedVersion JOIN recruitment_pipeline_definitions publishedDefinition ON publishedDefinition.Id=publishedVersion.PipelineDefinitionId
         WHERE publishedDefinition.ClientId=r.ClientId AND publishedVersion.Status='Published' AND publishedVersion.ScopeType IN ('Position','Hybrid'))=1
  LIMIT 1)
) PipelineStageId,
CASE
 WHEN EXISTS(SELECT 1 FROM recruitment_position_pipeline_instances hiringCase WHERE hiringCase.RequisitionId=r.Id) THEN COALESCE((SELECT stageDefinition.StageName FROM recruitment_position_pipeline_instances hiringCase JOIN recruitment_position_stage_instances currentStage ON currentStage.Id=hiringCase.CurrentStageInstanceId JOIN recruitment_pipeline_stages stageDefinition ON stageDefinition.Id=currentStage.PipelineStageId WHERE hiringCase.RequisitionId=r.Id ORDER BY hiringCase.Id DESC LIMIT 1),'Pipeline complete')
 WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=r.Id) AND
      (SELECT COUNT(*) FROM recruitment_pipeline_versions publishedVersion JOIN recruitment_pipeline_definitions publishedDefinition ON publishedDefinition.Id=publishedVersion.PipelineDefinitionId WHERE publishedDefinition.ClientId=r.ClientId AND publishedVersion.Status='Published' AND publishedVersion.ScopeType IN ('Position','Hybrid'))=1
 THEN COALESCE((SELECT initialStage.StageName FROM recruitment_pipeline_stages initialStage JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=initialStage.PipelineVersionId JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId WHERE definition.ClientId=r.ClientId AND versionRow.Status='Published' AND versionRow.ScopeType IN ('Position','Hybrid') AND initialStage.CardScope='Position' AND initialStage.IsInitial=TRUE AND initialStage.IsActive=TRUE LIMIT 1),'Work order intake')
 WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=r.Id) THEN 'Awaiting pipeline selection'
 ELSE '' END PipelineStageName,
COALESCE(
 (SELECT stageDefinition.StageType FROM recruitment_position_pipeline_instances hiringCase JOIN recruitment_position_stage_instances currentStage ON currentStage.Id=hiringCase.CurrentStageInstanceId JOIN recruitment_pipeline_stages stageDefinition ON stageDefinition.Id=currentStage.PipelineStageId WHERE hiringCase.RequisitionId=r.Id ORDER BY hiringCase.Id DESC LIMIT 1),
 CASE WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=r.Id) THEN 'Position' ELSE '' END
) PipelineStageType,
CASE
 WHEN EXISTS(SELECT 1 FROM recruitment_position_pipeline_instances hiringCase WHERE hiringCase.RequisitionId=r.Id) THEN COALESCE((SELECT hiringCase.Status FROM recruitment_position_pipeline_instances hiringCase WHERE hiringCase.RequisitionId=r.Id ORDER BY hiringCase.Id DESC LIMIT 1),'')
 WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=r.Id) AND
      (SELECT COUNT(*) FROM recruitment_pipeline_versions publishedVersion JOIN recruitment_pipeline_definitions publishedDefinition ON publishedDefinition.Id=publishedVersion.PipelineDefinitionId WHERE publishedDefinition.ClientId=r.ClientId AND publishedVersion.Status='Published' AND publishedVersion.ScopeType IN ('Position','Hybrid'))=1 THEN 'Ready to start'
 WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=r.Id) THEN 'Pipeline selection required'
 ELSE '' END PipelineStatus
FROM recruitment_requisitions r
LEFT JOIN clients c ON c.Id=r.ClientId
LEFT JOIN worklocations w ON w.Id=r.BranchId
LEFT JOIN authusers requesterUser ON requesterUser.Id=r.RequesterUserId
LEFT JOIN employees requester ON requester.Id=r.RequestedByEmployeeId
LEFT JOIN employees repl ON repl.Id=r.ReplacementEmployeeId
{where}";

    private static string OpenPositionSql(string where) => $@"SELECT p.*,r.RfrNumber,r.RequestDate,COALESCE(r.WorkMode,'') WorkMode,
{RecruitmentHiringProgress.SelectFor("p")}
COALESCE(r.JobLocation,'') RequisitionJobLocation,COALESCE(r.WorkMode,'') RequisitionWorkMode,
COALESCE(r.ExperienceRange,'') RequisitionExperienceRange,COALESCE(r.SalaryMin,0) RequisitionSalaryMin,
COALESCE(r.SalaryMax,0) RequisitionSalaryMax,COALESCE(r.Currency,'') RequisitionCurrency,
COALESCE(r.NumberOfOpenings,0) RequisitionNumberOfOpenings,
c.Name ClientName,COALESCE(w.Name,'') BranchName,COALESCE(u.DisplayName,u.Email,'') RecruiterName,
pipelineInstance.Id PipelineInstanceId,
COALESCE(pipelineInstance.PipelineVersionId,
 (SELECT versionRow.Id FROM recruitment_pipeline_versions versionRow JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
  WHERE definition.ClientId=p.ClientId AND versionRow.Status='Published' AND versionRow.ScopeType IN ('Position','Hybrid')
    AND EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=p.RequisitionId)
    AND (SELECT COUNT(*) FROM recruitment_pipeline_versions publishedVersion JOIN recruitment_pipeline_definitions publishedDefinition ON publishedDefinition.Id=publishedVersion.PipelineDefinitionId WHERE publishedDefinition.ClientId=p.ClientId AND publishedVersion.Status='Published' AND publishedVersion.ScopeType IN ('Position','Hybrid'))=1 LIMIT 1)
) PipelineVersionId,
COALESCE(pipelineStage.Id,
 (SELECT initialStage.Id FROM recruitment_pipeline_stages initialStage JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=initialStage.PipelineVersionId JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
  WHERE definition.ClientId=p.ClientId AND versionRow.Status='Published' AND versionRow.ScopeType IN ('Position','Hybrid') AND initialStage.CardScope='Position' AND initialStage.IsInitial=TRUE AND initialStage.IsActive=TRUE
    AND EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=p.RequisitionId)
    AND (SELECT COUNT(*) FROM recruitment_pipeline_versions publishedVersion JOIN recruitment_pipeline_definitions publishedDefinition ON publishedDefinition.Id=publishedVersion.PipelineDefinitionId WHERE publishedDefinition.ClientId=p.ClientId AND publishedVersion.Status='Published' AND publishedVersion.ScopeType IN ('Position','Hybrid'))=1 LIMIT 1)
) PipelineStageId,
CASE
 WHEN pipelineStage.Id IS NOT NULL THEN pipelineStage.StageName
 WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=p.RequisitionId) AND
      (SELECT COUNT(*) FROM recruitment_pipeline_versions publishedVersion JOIN recruitment_pipeline_definitions publishedDefinition ON publishedDefinition.Id=publishedVersion.PipelineDefinitionId WHERE publishedDefinition.ClientId=p.ClientId AND publishedVersion.Status='Published' AND publishedVersion.ScopeType IN ('Position','Hybrid'))=1
 THEN COALESCE((SELECT initialStage.StageName FROM recruitment_pipeline_stages initialStage JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=initialStage.PipelineVersionId JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId WHERE definition.ClientId=p.ClientId AND versionRow.Status='Published' AND versionRow.ScopeType IN ('Position','Hybrid') AND initialStage.CardScope='Position' AND initialStage.IsInitial=TRUE AND initialStage.IsActive=TRUE LIMIT 1),'Work order intake')
 WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=p.RequisitionId) THEN 'Awaiting pipeline selection'
 ELSE '' END PipelineStageName,
COALESCE(pipelineStage.StageType,CASE WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=p.RequisitionId) THEN 'Position' ELSE '' END) PipelineStageType,
CASE
 WHEN pipelineInstance.Id IS NOT NULL THEN COALESCE(pipelineInstance.Status,'')
 WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=p.RequisitionId) AND
      (SELECT COUNT(*) FROM recruitment_pipeline_versions publishedVersion JOIN recruitment_pipeline_definitions publishedDefinition ON publishedDefinition.Id=publishedVersion.PipelineDefinitionId WHERE publishedDefinition.ClientId=p.ClientId AND publishedVersion.Status='Published' AND publishedVersion.ScopeType IN ('Position','Hybrid'))=1 THEN 'Ready to start'
 WHEN EXISTS(SELECT 1 FROM recruitment_work_order_lines linkedLine WHERE linkedLine.RequisitionId=p.RequisitionId) THEN 'Pipeline selection required'
 ELSE '' END PipelineStatus,
(SELECT jd.Id FROM recruitment_job_description_versions jd WHERE jd.RequisitionId=p.RequisitionId ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1) LatestJobDescriptionVersionId,
(SELECT jd.VersionNumber FROM recruitment_job_description_versions jd WHERE jd.RequisitionId=p.RequisitionId ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1) LatestJobDescriptionVersionNumber,
COALESCE((SELECT jd.Status FROM recruitment_job_description_versions jd WHERE jd.RequisitionId=p.RequisitionId ORDER BY jd.VersionNumber DESC,jd.Id DESC LIMIT 1),'Not Started') JobDescriptionStatus
FROM recruitment_open_positions p
JOIN recruitment_requisitions r ON r.Id=p.RequisitionId
LEFT JOIN clients c ON c.Id=p.ClientId
LEFT JOIN worklocations w ON w.Id=p.BranchId
LEFT JOIN authusers u ON u.Id=p.RecruiterUserId
LEFT JOIN recruitment_position_pipeline_instances pipelineInstance ON pipelineInstance.Id=(
 SELECT latestPipeline.Id FROM recruitment_position_pipeline_instances latestPipeline
 WHERE latestPipeline.PositionId=p.Id ORDER BY latestPipeline.Id DESC LIMIT 1)
LEFT JOIN recruitment_position_stage_instances pipelineStageInstance ON pipelineStageInstance.Id=pipelineInstance.CurrentStageInstanceId
LEFT JOIN recruitment_pipeline_stages pipelineStage ON pipelineStage.Id=pipelineStageInstance.PipelineStageId
{where}";

    private static string ReferralSql(string where) => $@"SELECT r.*,p.PositionCode,p.PositionTitle,CONCAT(e.FirstName,' ',COALESCE(e.LastName,'')) ReferrerName
FROM recruitment_employee_referrals r
JOIN recruitment_open_positions p ON p.Id=r.PositionId
LEFT JOIN employees e ON e.Id=r.ReferrerEmployeeId
{where}";

    private static Task AuditAsync(MySqlConnection db, long id, string action, int userId, object payload, System.Data.IDbTransaction? transaction = null) => db.ExecuteAsync("INSERT INTO recruitment_audit (EntityType,EntityId,Action,NewValueJson,ChangedByUserId) VALUES ('RecruitmentRequisition',@Id,@Action,@Json,@UserId)", new { Id = id, Action = action, Json = JsonSerializer.Serialize(payload), UserId = userId }, transaction);

    private static Task EnsureCatalogAsync(MySqlConnection db) => db.ExecuteAsync(@"INSERT INTO workflowactivities (ActivityCode,DisplayName,ModuleCode,ResourceType,Description,IsActive) VALUES
('RFR.SUBMIT','Submit recruitment requisition','Talent Acquisition','RecruitmentRequisition','Recruitment requisition approval before open position creation.',TRUE)
ON DUPLICATE KEY UPDATE DisplayName=VALUES(DisplayName),ModuleCode=VALUES(ModuleCode),ResourceType=VALUES(ResourceType),Description=VALUES(Description),IsActive=VALUES(IsActive);
INSERT INTO workflow_action_rules (ActivityCode,HttpMethod,PathPattern,ResourceType,ResourceIdSource,ResourceIdRouteKey,ClientIdSource,ClientIdSql,ClientLookupTable,ClientLookupKeyColumn,ClientLookupClientColumn,TriggerMode,IsActive) VALUES
('RFR.SUBMIT','POST','/api/ess/recruitment/requisitions/{id}/submit','RecruitmentRequisition','route.id','id','','','recruitment_requisitions','Id','ClientId','AfterSuccess',TRUE),
('RFR.SUBMIT','POST','/api/recruitment/requisitions/{id}/submit','RecruitmentRequisition','route.id','id','','','recruitment_requisitions','Id','ClientId','AfterSuccess',TRUE)
ON DUPLICATE KEY UPDATE ResourceType=VALUES(ResourceType),ResourceIdSource=VALUES(ResourceIdSource),ResourceIdRouteKey=VALUES(ResourceIdRouteKey),ClientLookupTable=VALUES(ClientLookupTable),ClientLookupKeyColumn=VALUES(ClientLookupKeyColumn),ClientLookupClientColumn=VALUES(ClientLookupClientColumn),TriggerMode=VALUES(TriggerMode);");

    private static async Task EnsureTablesAsync(MySqlConnection db)
    {
        await db.ExecuteAsync(@"CREATE TABLE IF NOT EXISTS recruitment_requisitions (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,RfrNumber VARCHAR(80) NOT NULL,RequestDate DATE NOT NULL DEFAULT (CURRENT_DATE),RequestedByEmployeeId INT NOT NULL,RequestedByUserId INT NOT NULL,RequesterUserId INT NULL,ClientId INT NOT NULL,BranchId INT NOT NULL DEFAULT 0,BusinessUnit VARCHAR(120) NOT NULL DEFAULT '',Department VARCHAR(120) NOT NULL DEFAULT '',CostCenter VARCHAR(120) NOT NULL DEFAULT '',PositionTitle VARCHAR(180) NOT NULL,PositionCategory VARCHAR(120) NOT NULL DEFAULT '',EmploymentType VARCHAR(80) NOT NULL DEFAULT '',HiringType VARCHAR(80) NOT NULL DEFAULT '',NumberOfOpenings INT NOT NULL DEFAULT 1,IsReplacement BOOLEAN NOT NULL DEFAULT FALSE,ReplacementEmployeeId INT NULL,TargetJoiningDate DATE NULL,JobLocation VARCHAR(160) NOT NULL DEFAULT '',WorkMode VARCHAR(40) NOT NULL DEFAULT 'Office',ClientProjectId INT NULL,Project VARCHAR(160) NOT NULL DEFAULT '',BudgetAvailable BOOLEAN NOT NULL DEFAULT FALSE,BudgetAmount DECIMAL(18,2) NOT NULL DEFAULT 0,HiringPriority VARCHAR(40) NOT NULL DEFAULT 'Normal',BusinessJustification TEXT NULL,ReasonForHiring VARCHAR(500) NOT NULL DEFAULT '',ExperienceRange VARCHAR(80) NOT NULL DEFAULT '',Qualification TEXT NOT NULL DEFAULT (''),RequiredSkills TEXT NULL,PreferredSkills TEXT NULL,Certifications VARCHAR(500) NOT NULL DEFAULT '',Languages VARCHAR(250) NOT NULL DEFAULT '',SalaryMin DECIMAL(18,2) NOT NULL DEFAULT 0,SalaryMax DECIMAL(18,2) NOT NULL DEFAULT 0,Currency VARCHAR(10) NOT NULL DEFAULT 'INR',Benefits TEXT NULL,Status VARCHAR(40) NOT NULL DEFAULT 'Draft',WorkflowInstanceId BIGINT NULL,OpenPositionId BIGINT NULL,SubmittedAt DATETIME NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_rfr_number (RfrNumber),INDEX IX_recruitment_rfr_client_status (ClientId,Status),INDEX IX_recruitment_rfr_requester (RequestedByEmployeeId,Status));
CREATE TABLE IF NOT EXISTS recruitment_open_positions (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,RequisitionId BIGINT NOT NULL,PositionCode VARCHAR(80) NOT NULL,ClientId INT NOT NULL,BranchId INT NOT NULL DEFAULT 0,BusinessUnit VARCHAR(120) NOT NULL DEFAULT '',Department VARCHAR(120) NOT NULL DEFAULT '',CostCenter VARCHAR(120) NOT NULL DEFAULT '',PositionTitle VARCHAR(180) NOT NULL,PositionCategory VARCHAR(120) NOT NULL DEFAULT '',EmploymentType VARCHAR(80) NOT NULL DEFAULT '',HiringType VARCHAR(80) NOT NULL DEFAULT '',NumberOfPositions INT NOT NULL DEFAULT 1,ApprovedPositions INT NOT NULL DEFAULT 1,FilledPositions INT NOT NULL DEFAULT 0,CancelledPositions INT NOT NULL DEFAULT 0,OnHoldPositions INT NOT NULL DEFAULT 0,RemainingPositions INT NOT NULL DEFAULT 1,TargetJoiningDate DATE NULL,JobLocation VARCHAR(160) NOT NULL DEFAULT '',Project VARCHAR(160) NOT NULL DEFAULT '',BudgetAvailable BOOLEAN NOT NULL DEFAULT FALSE,BudgetAmount DECIMAL(18,2) NOT NULL DEFAULT 0,SalaryMin DECIMAL(18,2) NOT NULL DEFAULT 0,SalaryMax DECIMAL(18,2) NOT NULL DEFAULT 0,Currency VARCHAR(10) NOT NULL DEFAULT 'INR',HiringPriority VARCHAR(40) NOT NULL DEFAULT '',RequiredSkills TEXT NULL,PreferredSkills TEXT NULL,ExperienceRange VARCHAR(80) NOT NULL DEFAULT '',Status VARCHAR(40) NOT NULL DEFAULT 'Open',RecruiterUserId INT NOT NULL DEFAULT 0,CandidateCount INT NOT NULL DEFAULT 0,InterviewCount INT NOT NULL DEFAULT 0,OfferCount INT NOT NULL DEFAULT 0,JoinedCount INT NOT NULL DEFAULT 0,SnapshotJson JSON NULL,PublishedAt DATETIME NULL,ClosedAt DATETIME NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_open_position_rfr (RequisitionId),UNIQUE KEY UX_recruitment_position_code (PositionCode),INDEX IX_recruitment_position_client_status (ClientId,Status));
CREATE TABLE IF NOT EXISTS recruitment_number_sequences (
Id INT PRIMARY KEY AUTO_INCREMENT,ClientId INT NOT NULL DEFAULT 0,SeriesCode VARCHAR(30) NOT NULL,LastNumber INT NOT NULL DEFAULT 0,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_number_sequence (ClientId,SeriesCode));
CREATE TABLE IF NOT EXISTS recruitment_position_timeline (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,PositionId BIGINT NOT NULL,EventType VARCHAR(80) NOT NULL,EventTitle VARCHAR(180) NOT NULL,EventDetails VARCHAR(1000) NOT NULL DEFAULT '',ActorUserId INT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_position_timeline (PositionId,CreatedAt));
CREATE TABLE IF NOT EXISTS recruitment_position_notes (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,PositionId BIGINT NOT NULL,NoteType VARCHAR(80) NOT NULL DEFAULT 'General',NoteText TEXT NOT NULL,CreatedByUserId INT NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_position_notes (PositionId,CreatedAt));
CREATE TABLE IF NOT EXISTS recruitment_position_checklist (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,PositionId BIGINT NOT NULL,ChecklistName VARCHAR(180) NOT NULL,Stage VARCHAR(120) NOT NULL DEFAULT '',Mandatory BOOLEAN NOT NULL DEFAULT TRUE,IsCompleted BOOLEAN NOT NULL DEFAULT FALSE,CompletedByUserId INT NULL,CompletedAt DATETIME NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_position_checklist (PositionId,ChecklistName));
CREATE TABLE IF NOT EXISTS recruitment_recruiter_assignments (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,PositionId BIGINT NOT NULL,PrimaryRecruiterUserId INT NOT NULL,SecondaryRecruiterUserId INT NOT NULL DEFAULT 0,AssignmentDate DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,AssignmentReason VARCHAR(1000) NOT NULL DEFAULT '',AssignmentStatus VARCHAR(40) NOT NULL DEFAULT 'Active',AssignedByUserId INT NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_recruiter_assignment (PositionId,AssignmentStatus));
CREATE TABLE IF NOT EXISTS recruitment_partner_assignments (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,PositionId BIGINT NOT NULL,PartnerType VARCHAR(40) NOT NULL,PartnerId INT NOT NULL,AssignmentDate DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,Priority VARCHAR(40) NOT NULL DEFAULT 'Normal',DueDate DATE NULL,ExpectedProfiles INT NOT NULL DEFAULT 0,Status VARCHAR(40) NOT NULL DEFAULT 'Assigned',Remarks VARCHAR(1000) NOT NULL DEFAULT '',AssignedByUserId INT NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_partner_assignment (PositionId,PartnerType,Status));
CREATE TABLE IF NOT EXISTS recruitment_job_publications (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,PositionId BIGINT NOT NULL,Channel VARCHAR(120) NOT NULL,PublishingDate DATE NOT NULL,ExpiryDate DATE NULL,Status VARCHAR(40) NOT NULL DEFAULT 'Published',Remarks VARCHAR(1000) NOT NULL DEFAULT '',PublishedByUserId INT NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_publication (PositionId,Channel,Status));
CREATE TABLE IF NOT EXISTS recruitment_referral_campaigns (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,PositionId BIGINT NOT NULL,CampaignName VARCHAR(180) NOT NULL,StartDate DATE NOT NULL,EndDate DATE NOT NULL,ReferralReward DECIMAL(18,2) NOT NULL DEFAULT 0,VisibilityCompany VARCHAR(120) NOT NULL DEFAULT '',VisibilityDepartment VARCHAR(120) NOT NULL DEFAULT '',VisibilityBusinessUnit VARCHAR(120) NOT NULL DEFAULT '',VisibilityLocation VARCHAR(120) NOT NULL DEFAULT '',VisibilityEmploymentType VARCHAR(120) NOT NULL DEFAULT '',Status VARCHAR(40) NOT NULL DEFAULT 'Open',CreatedByUserId INT NOT NULL,CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_referral_campaign (PositionId,Status,EndDate));
CREATE TABLE IF NOT EXISTS recruitment_employee_referrals (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,PositionId BIGINT NOT NULL,ReferrerEmployeeId INT NOT NULL,CandidateId BIGINT NULL,ApplicationId BIGINT NULL,CandidateName VARCHAR(180) NOT NULL,CandidateEmail VARCHAR(180) NOT NULL DEFAULT '',CandidatePhone VARCHAR(50) NOT NULL DEFAULT '',Relationship VARCHAR(120) NOT NULL DEFAULT '',Remarks VARCHAR(1000) NOT NULL DEFAULT '',Status VARCHAR(40) NOT NULL DEFAULT 'Submitted',CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,INDEX IX_recruitment_employee_referrals (ReferrerEmployeeId,Status),INDEX IX_recruitment_position_referrals (PositionId,Status),INDEX IX_recruitment_referral_candidate (CandidateId));
CREATE TABLE IF NOT EXISTS recruitment_requisition_documents (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,RequisitionId BIGINT NOT NULL,DocumentCategory VARCHAR(120) NOT NULL DEFAULT 'Other',FileName VARCHAR(260) NOT NULL DEFAULT '',ContentType VARCHAR(120) NOT NULL DEFAULT '',StoragePath VARCHAR(500) NOT NULL DEFAULT '',UploadedBy INT NULL,UploadedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_doc_rfr (RequisitionId));
CREATE TABLE IF NOT EXISTS recruitment_audit (
Id BIGINT PRIMARY KEY AUTO_INCREMENT,EntityType VARCHAR(80) NOT NULL,EntityId BIGINT NOT NULL,Action VARCHAR(80) NOT NULL,OldValueJson JSON NULL,NewValueJson JSON NULL,ChangedByUserId INT NULL,ChangedOn DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,INDEX IX_recruitment_audit (EntityType,EntityId,ChangedOn));");

        await EnsureColumnAsync(db, "recruitment_requisitions", "BudgetApproverUserId", "INT NULL");
        await EnsureColumnAsync(db, "recruitment_requisitions", "NegotiationSlaExtensionMinutes", "INT NULL");
        await EnsureColumnAsync(db, "recruitment_requisitions", "BudgetApprovalWorkflowInstanceId", "BIGINT NULL");
        await EnsureColumnAsync(db, "recruitment_requisitions", "BudgetApprovalStatus", "VARCHAR(30) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_open_positions", "businessunit", "VARCHAR(120) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_open_positions", "costcenter", "VARCHAR(120) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_open_positions", "approvedpositions", "INT NOT NULL DEFAULT 1");
        await EnsureColumnAsync(db, "recruitment_open_positions", "filledpositions", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "cancelledpositions", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "onholdpositions", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "remainingpositions", "INT NOT NULL DEFAULT 1");
        await EnsureColumnAsync(db, "recruitment_open_positions", "budgetavailable", "BOOLEAN NOT NULL DEFAULT FALSE");
        await EnsureColumnAsync(db, "recruitment_open_positions", "budgetamount", "DECIMAL(18,2) NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "preferredskills", "TEXT NULL");
        await EnsureColumnAsync(db, "recruitment_open_positions", "recruiteruserid", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "candidatecount", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "interviewcount", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "offercount", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "joinedcount", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(db, "recruitment_open_positions", "snapshotjson", "JSON NULL");
        await EnsureColumnAsync(db, "recruitment_open_positions", "publishedat", "DATETIME NULL");
        await EnsureColumnAsync(db, "recruitment_open_positions", "closedat", "DATETIME NULL");
        await EnsureColumnAsync(db, "recruitment_requisitions", "externalpositioncode", "VARCHAR(80) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_requisitions", "requesteruserid", "INT NULL");
        var requesterIndex = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='recruitment_requisitions' AND index_name='IX_recruitment_rfr_requester_user'");
        if (requesterIndex == 0) await db.ExecuteAsync("CREATE INDEX IX_recruitment_rfr_requester_user ON recruitment_requisitions (RequesterUserId,Status)");
        await EnsureColumnAsync(db, "recruitment_requisitions", "sourcetype", "VARCHAR(80) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_requisitions", "sourcereference", "VARCHAR(240) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_requisitions", "sourcedocumentname", "VARCHAR(500) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_requisitions", "sourcedocumentdate", "DATE NULL");
        await EnsureColumnAsync(db, "recruitment_requisitions", "sourceauthority", "VARCHAR(240) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_requisitions", "externalapprovalstatus", "VARCHAR(80) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(db, "recruitment_requisitions", "ctcflexibilitypercent", "DECIMAL(6,2) NULL");
        await EnsureColumnAsync(db, "recruitment_requisitions", "sourcenotes", "TEXT NULL");
        await EnsureColumnAsync(db, "recruitment_requisitions", "sourceparsedjson", "JSON NULL");
        await EnsureColumnAsync(db, "recruitment_requisition_documents", "documentcategory", "VARCHAR(120) NOT NULL DEFAULT 'Other'");

        await db.ExecuteAsync(@"UPDATE recruitment_open_positions SET approvedpositions=NumberOfPositions WHERE approvedpositions=1 AND NumberOfPositions<>1;
UPDATE recruitment_open_positions SET remainingpositions=GREATEST(0,approvedpositions-filledpositions-cancelledpositions-onholdpositions) WHERE remainingpositions=1 OR remainingpositions IS NULL;");
    }

    private static async Task EnsureColumnAsync(MySqlConnection db, string tableName, string columnName, string definition)
    {
        var exists = await db.ExecuteScalarAsync<int>(
            @"SELECT COUNT(*)
FROM information_schema.columns
WHERE table_schema = DATABASE()
  AND table_name = @TableName
  AND LOWER(column_name) = @ColumnName;",
            new { TableName = tableName, ColumnName = columnName.ToLowerInvariant() });

        if (exists == 0)
        {
            await db.ExecuteAsync($"ALTER TABLE `{tableName}` ADD COLUMN `{columnName.ToLowerInvariant()}` {definition}");
        }
    }

    private sealed class RequesterRow
    {
        public int Id { get; set; }
        public int ClientId { get; set; }
        public string Department { get; set; } = "";
    }
    private sealed class WorkOrderLinkRow
    {
        public long Id { get; set; }
        public int ClientId { get; set; }
        public long? RequisitionId { get; set; }
        public int LineNumber { get; set; }
    }
    private sealed class LinkedHiringCasePipeline
    {
        public long PipelineVersionId { get; set; }
        public int StartedByUserId { get; set; }
    }
    private sealed class RecruiterWorkloadRow
    {
        public int RecruiterUserId { get; set; }
        public string RecruiterName { get; set; } = "";
        public int ActiveOpenPositions { get; set; }
    }
    private sealed class StatusCount
    {
        public string Status { get; set; } = "";
        public int Count { get; set; }
    }
    private sealed class RecruitmentSettingRow
    {
        public bool RecruitmentEnabled { get; set; }
        public bool AllowEmployeeRfrCreation { get; set; }
        public bool AllowReplacementHiring { get; set; }
        public bool AllowMultipleRecruiters { get; set; }
        public bool EnableVendorHiring { get; set; }
        public bool EnableConsultantHiring { get; set; }
        public bool EnableInternalHiring { get; set; }
        public bool EnableReferralHiring { get; set; }
        public bool EnableDocumentVerification { get; set; }
    }
    private sealed class EmployeeScope
    {
        public int ClientId { get; set; }
        public string Department { get; set; } = "";
        public string BusinessUnit { get; set; } = "";
        public string WorkLocation { get; set; } = "";
        public string EmploymentType { get; set; } = "";
    }
}
