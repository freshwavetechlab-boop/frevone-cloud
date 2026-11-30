using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class ManagedLocationSalaryCalculationTests
{
    [Fact] public void StaleSavedAttendanceKeepsOnlyLocationIdentitiesForTemporaryWhatIf()
    {
        var row=new ManualLocationAttendanceRow{EmployeeId=1,WorkLocationId=2,PayrollDivisor=4,Days=Enumerable.Range(1,30).ToDictionary(day=>day,_=>"P")};
        var before=JsonSerializer.Serialize(row);
        var state=Assert.Single(PayRunRepository.ManagedSimulationLocationStates("2026-11",[row],savedProofValid:false));
        Assert.Equal(2,state.WorkLocationId);Assert.Null(state.PresentDays);Assert.Null(state.PayableDays);
        Assert.Equal(before,JsonSerializer.Serialize(row));
    }
    [Fact] public void PendingUnallocatedDatesStayNullButExplicitAbsenceAndInapplicableDatesRemainKnown()
    {
        var a=new ManualLocationAttendanceRow{EmployeeId=1,WorkLocationId=1,PayrollDivisor=31,Days=Enumerable.Range(1,31).ToDictionary(day=>day,_=>"N/A")};
        var b=new ManualLocationAttendanceRow{EmployeeId=1,WorkLocationId=2,PayrollDivisor=31,Days=Enumerable.Range(1,31).ToDictionary(day=>day,_=>"N/A")};
        Assert.All(PayRunRepository.ManagedSimulationLocationStates("2026-10",[a,b]),row=>Assert.Null(row.PayableDays));
        a.Days=Enumerable.Range(1,31).ToDictionary(day=>day,_=>"A");
        Assert.All(PayRunRepository.ManagedSimulationLocationStates("2026-10",[a,b]),row=>Assert.Equal(0,row.PayableDays));
        a.ApplicableDays=[1];b.ApplicableDays=[1];a.Days=Enumerable.Range(1,31).ToDictionary(day=>day,day=>day==1?"P":"N/A");
        Assert.Equal(1,PayRunRepository.ManagedSimulationLocationStates("2026-10",[a,b])[0].PayableDays);
    }
    [Fact] public void LocationSimulationsRespectSelectedClientAccess()
    {
        var actor=new AuthUser{Id=1,IsActive=true,ClientAccessMode="Selected",AssignedClientIds=[11],Permissions=["payroll.run"]};
        Assert.True(PayrollCalculationEndpoints.CanAccess(actor,11,true));Assert.False(PayrollCalculationEndpoints.CanAccess(actor,12,true));
    }
    private static PayrollReviewComponent Component(string id,string code,string type,string expression="0",string category="Earning",bool proRata=true,int priority=10,string statutory="None") =>
        new(id,code,category,category=="Deduction"?"Regular Deduction":"Regular Earning",statutory,type,expression,type=="Formula"?expression:"","",proRata,true,true,priority,"Fixed Pay");
    private static (PayrollSimulationRequest Request,LocationSalaryRulesDocument Rules,Dictionary<int,WorkLocation> Locations) Fixture()
    {
        List<PayrollReviewComponent> components=[Component("1","BASIC","Fixed Amount"),Component("2","HRA","Formula","BASIC*LOCATION_HRA_RATE/100",priority:20),
            Component("3","PHONE","Fixed Amount",priority:30),Component("4","RECOVERY","Fixed Amount",category:"Deduction",proRata:false,priority:40)];
        var rules=new LocationSalaryRulesDocument {ClientId=11,Revision=7,Rules=[
            new(){Id="hra-a",ComponentId="2",WorkLocationId=1,CalculationType="Percent",Value=20},
            new(){Id="hra-b",ComponentId="2",WorkLocationId=2,CalculationType="Percent",Value=10}],Bindings=[
            new(){TemplateId="Main",ComponentId="2",Source="LocationRule",Scope="PerLocation"}]};
        var request=new PayrollSimulationRequest {Mode="Template",ClientId=11,TemplateId="Main",PayPeriod="2026-10",PayrollDays=31,PresentDays=31,PayableDays=31,
            WorkLocationId=1,AnnualCtc=0,AmountOverrides=new(){["1"]=31000,["3"]=1000,["4"]=500},
            Snapshot=new("Template",11,"",0,components,components.Select(c=>new PayrollReviewLine(c.Id)).ToList()),
            LocationInputs=[new(1,15,15),new(2,16,16)]};
        request.LocationOperandTokens=LocationSalaryRules.DeclaredOperandTokens(rules,components.ToDictionary(c=>c.Id,c=>c.Code));
        return(request,rules,new(){[1]=new(){Id=1,ClientId=11,Name="A",State="State"},[2]=new(){Id=2,ClientId=11,Name="B",State="State"}});
    }
    private static PayrollSimulationResult Run((PayrollSimulationRequest Request,LocationSalaryRulesDocument Rules,Dictionary<int,WorkLocation> Locations) f,PfPolicyPeriod? policy=null) =>
        PayRunRepository.SimulateManagedTemplate(f.Request,f.Rules,f.Locations,policy);
    private static void Complete(PayrollSimulationResult result)=>Assert.True(result.Complete,string.Join(" | ",result.Issues.Select(i=>i.Message)));

    [Fact] public void OneMainUsesLocationRatesAndMonthlyRecoveryOnceWithNoMutation()
    {
        var f=Fixture();var before=JsonSerializer.Serialize(new{f.Request.Snapshot,f.Rules});var result=Run(f);Complete(result);
        Assert.Equal(36600,result.Gross);Assert.Equal(500,result.Deductions);Assert.Equal(36100,result.Net);
        Assert.Equal(4600,result.Lines.Single(l=>l.Code=="HRA").Earned);
        Assert.Equal(4600,result.Lines.Single(l=>l.Code=="HRA").Monthly);
        Assert.Equal(2,result.Lines.Single(l=>l.Code=="HRA").LocationParts!.Count);
        Assert.All(result.LocationAllocations!.Parts,p=>Assert.Equal("Main",p.SalaryStructureId));
        Assert.Equal("MainLocationRules",result.LocationAllocations.Origin);
        Assert.Equal(before,JsonSerializer.Serialize(new{f.Request.Snapshot,f.Rules}));
    }
    [Fact] public void SingleLocationSameFormulaAndEmployeeInputArePreserved()
    {
        var f=Fixture();f.Request.LocationInputs=[new(1,31,31)];var result=Run(f);Complete(result);
        Assert.Equal(38200,result.Gross);Assert.Equal(37700,result.Net);
    }
    [Fact] public void ManagedMoneyDoesNotRequireOrInferAFirstLocationReference()
    {
        var f=Fixture();f.Request.WorkLocationId=null;var a=Run(f);Complete(a);
        f.Request.LocationInputs!.Reverse();var b=Run(f);Complete(b);
        Assert.Equal(a.Net,b.Net);Assert.Equal(a.Gross,b.Gross);
        Assert.Equal(a.Lines.Select(l=>l.Monthly),b.Lines.Select(l=>l.Monthly));
        Assert.Null(a.LocationAllocations!.ReferenceAssignmentId);
    }
    [Fact] public void ExplicitLocationZeroDoesNotFallThroughToEmployeeAmount()
    {
        var f=Fixture();f.Rules.Bindings.Add(new(){TemplateId="Main",ComponentId="3",Source="LocationRule",Scope="PerLocation"});
        f.Rules.Rules.AddRange([new(){Id="phone-a",ComponentId="3",WorkLocationId=1,Value=0},new(){Id="phone-b",ComponentId="3",WorkLocationId=2,Value=0}]);
        var result=Run(f);Complete(result);Assert.Equal(0,result.Lines.Single(l=>l.Code=="PHONE").Earned);Assert.Equal(35100,result.Net);
    }
    [Fact] public void MissingLocationDoesNotBorrowAnotherLocationOrEmployeeValue()
    {
        var f=Fixture();f.Rules.Rules.RemoveAt(1);var result=Run(f);Assert.False(result.Complete);Assert.Null(result.Net);
        Assert.Contains(result.Issues,i=>i.Message.Contains("no salary rule"));
    }
    [Fact] public void LocationRuleBindingNeverSilentlyReplacesExistingFormula()
    {
        var f=Fixture();f.Request.Snapshot=f.Request.Snapshot! with {Components=f.Request.Snapshot.Components.Select(c=>c.Code=="HRA"?c with{Formula="BASIC*20%",Value=""}:c).ToList()};
        var result=Run(f);Assert.False(result.Complete);Assert.Contains(result.Issues,i=>i.Message.Contains("LOCATION_HRA_RATE"));
    }
    [Fact] public void MonthlyScopeRejectsDifferentLocationOperandsInsteadOfPickingFirst()
    {
        var f=Fixture();f.Rules.Bindings[0].Scope="Monthly";var result=Run(f);Assert.False(result.Complete);
        Assert.Contains(result.Issues,i=>i.Message.Contains("once-per-month location rate"));
    }
    [Fact] public void MonthlyFixedLocationRecoveryIsOnceAndConflictingValuesRequireReview()
    {
        var f=Fixture();f.Rules.Bindings.Add(new(){TemplateId="Main",ComponentId="4",Source="LocationRule",Scope="Monthly"});
        f.Rules.Rules.AddRange([new(){Id="rec-a",ComponentId="4",WorkLocationId=1,Value=700},new(){Id="rec-b",ComponentId="4",WorkLocationId=2,Value=700}]);
        var result=Run(f);Complete(result);Assert.Equal(700,result.Deductions);
        f.Rules.Rules[^1].Value=800;result=Run(f);Assert.False(result.Complete);Assert.Contains(result.Issues,i=>i.Message.Contains("monthly fixed inputs differ",StringComparison.OrdinalIgnoreCase));
    }
    [Fact] public void ExplicitReferenceCannotMakeForeignLocationValid()
    {
        var f=Fixture();f.Request.LocationInputs=[new(1,15,15),new(99,16,16)];var result=Run(f);Assert.False(result.Complete);
        Assert.Contains(result.Issues,i=>i.Message.Contains("client work location"));
    }
    [Fact] public void LocationPartsMustMatchAggregateDaysAndFractionsAreRetained()
    {
        var f=Fixture();f.Request.LocationInputs=[new(1,15.5m,15.5m),new(2,15.5m,15.5m)];var result=Run(f);Complete(result);
        Assert.Equal(4650,result.Lines.Single(l=>l.Code=="HRA").Earned);
        f.Request.PayableDays=30;result=Run(f);Assert.False(result.Complete);
    }
    [Fact] public void PartialMonthAppliesAttendanceExactlyOnce()
    {
        var f=Fixture();f.Request.LocationInputs=[new(1,9,9),new(2,10,10)];f.Request.PresentDays=f.Request.PayableDays=19;
        var result=Run(f);Complete(result);Assert.Equal(19000,result.Lines.Single(l=>l.Code=="BASIC").Earned);
        Assert.Equal(2800,result.Lines.Single(l=>l.Code=="HRA").Earned);Assert.Equal(21912.90m,result.Net);
    }
    [Fact] public void MonthlyFormulaDisplaysTheCombinedEarnedBaseResultRatherThanOneLocationProjection()
    {
        var f=Fixture();f.Request.LocationInputs=[new(1,9,9),new(2,10,10)];f.Request.PresentDays=f.Request.PayableDays=19;
        f.Request.AmountOverrides.Remove("4");
        f.Request.Snapshot=f.Request.Snapshot! with{Components=f.Request.Snapshot.Components.Select(c=>c.Id=="4"
            ?Component("4","RECOVERY","Formula","BASIC_EARNED*5%",category:"Deduction",proRata:false,priority:40):c).ToList()};
        var result=Run(f);Complete(result);var recovery=result.Lines.Single(l=>l.Code=="RECOVERY");
        Assert.Equal(950,recovery.Monthly);Assert.Equal(950,recovery.Earned);Assert.Equal(21462.90m,result.Net);
    }
    [Fact] public void RateRuleCannotConvertDailyWagesToMonthlyAmount()
    {
        var f=Fixture();f.Rules.Bindings.Add(new(){TemplateId="Main",ComponentId="3",Source="LocationRule",Scope="PerLocation"});
        f.Rules.Rules.AddRange([new(){Id="phone-a",ComponentId="3",WorkLocationId=1,CalculationType="DailyRate",Value=100},new(){Id="phone-b",ComponentId="3",WorkLocationId=2,CalculationType="DailyRate",Value=100}]);
        Assert.Contains(Run(f).Issues,i=>i.Message.Contains("different monthly/daily units"));
    }
    [Fact] public void NumericLocationOperandsCannotBeSuppliedWithoutTrustedDeclaration()
    {
        var f=Fixture();f.Request.LocationOperandTokens=null;Assert.Throws<InvalidOperationException>(()=>Run(f));
        f.Request.LocationOperandTokens=new HashSet<string>();Assert.Throws<InvalidOperationException>(()=>Run(f));
    }
    [Fact] public void PublishedPfUsesOneCombinedMonthlyBaseAndCap()
    {
        var f=Fixture();var pf=Component("5","PF","Formula","0","Deduction",false,50,"PF Employee");
        f.Request.Snapshot=f.Request.Snapshot! with{Components=[..f.Request.Snapshot.Components,pf],Lines=[..f.Request.Snapshot.Lines,new("5")]};
        var policy=new PfPolicyPeriod(new(2026,10,1),new(2026,10,31),[new(){Id="policy",VersionNumber=1,Status="Published",SalaryStructureId="Main",EffectiveFrom=new(2026,1,1),BaseComponentCode="BASIC",CeilingBasis="PayableDays",
            Contributions=[new(){ComponentId="5",ComponentCode="PF",StatutoryType="PF Employee",RatePercent=12,MonthlyWageCeiling=15000}]}],[]);
        var result=Run(f,policy);Complete(result);Assert.Equal(1800,result.Lines.Single(l=>l.Code=="PF").Earned);Assert.Equal(2300,result.Deductions);
        Assert.Contains("combined location base",result.Lines.Single(l=>l.Code=="PF").Source);
    }
}
