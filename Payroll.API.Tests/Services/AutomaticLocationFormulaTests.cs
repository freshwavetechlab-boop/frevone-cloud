using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class AutomaticLocationFormulaTests
{
    private static PayrollReviewComponent Component(string id,string code,string type="Fixed Amount",string expression="0",string category="Earning",bool proRata=true,int priority=10) =>
        new(id,code,category,category=="Deduction"?"Regular Deduction":"Regular Earning","None",type,expression,type=="Formula"?expression:"","",proRata,true,true,priority,"Fixed Pay");
    private static LocationSalaryRule Rule(string id,string component,int? location,string formula,string? category=null) =>
        new(){Id=id,ComponentId=component,WorkLocationId=location,CityCategory=category,CalculationType="Formula",Formula=formula,Value=null};
    private static (PayrollSimulationRequest Request,LocationSalaryRulesDocument Rules,Dictionary<int,WorkLocation> Locations) Fixture()
    {
        List<PayrollReviewComponent> components=[Component("1","BASIC"),Component("2","HRA",priority:20),Component("3","PHONE",priority:30),
            Component("4","RECOVERY",category:"Deduction",proRata:false,priority:40)];
        return(new(){Mode="Template",ClientId=11,TemplateId="Main",PayPeriod="2026-10",PayrollDays=31,PresentDays=31,PayableDays=31,AnnualCtc=0,
            WorkLocationId=1,AmountOverrides=new(){["1"]=31000,["2"]=9000,["3"]=1000,["4"]=500},
            Snapshot=new("Template",11,"",0,components,components.Select(c=>new PayrollReviewLine(c.Id)).ToList()),LocationInputs=[new(1,15,15),new(2,16,16)]},
            new(){ClientId=11,Revision=1,FormulaRulesEnabled=true,Rules=[Rule("a","2",1,"BASIC*20%"),Rule("b","2",2,"BASIC*10%")]},
            new(){[1]=new(){Id=1,ClientId=11,Name="A",State="State"},[2]=new(){Id=2,ClientId=11,Name="B",State="State"}});
    }
    private static PayrollSimulationResult Run((PayrollSimulationRequest Request,LocationSalaryRulesDocument Rules,Dictionary<int,WorkLocation> Locations) f) =>
        PayRunRepository.SimulateManagedTemplate(f.Request,f.Rules,f.Locations);
    private static void Complete(PayrollSimulationResult result)=>Assert.True(result.Complete,string.Join(" | ",result.Issues.Select(i=>i.Message)));
    private static void Replace((PayrollSimulationRequest Request,LocationSalaryRulesDocument Rules,Dictionary<int,WorkLocation> Locations) f,string id,PayrollReviewComponent value) =>
        f.Request.Snapshot=f.Request.Snapshot! with{Components=f.Request.Snapshot.Components.Select(c=>c.Id==id?value:c).ToList()};

    [Fact] public void FullExpressionsApplyWithoutBindingsAndDoNotMutateMainOrInputs()
    {
        var f=Fixture();var before=JsonSerializer.Serialize(new{f.Request.Snapshot,f.Request.AmountOverrides,f.Rules});var result=Run(f);Complete(result);
        Assert.Equal(36600,result.Gross);Assert.Equal(500,result.Deductions);Assert.Equal(36100,result.Net);
        Assert.Equal(4600,result.Lines.Single(l=>l.Code=="HRA").Earned);Assert.Empty(result.LocationComponentIds!);
        Assert.Equal(9000,result.ComponentInputs!["2"]);Assert.Equal(before,JsonSerializer.Serialize(new{f.Request.Snapshot,f.Request.AmountOverrides,f.Rules}));
    }
    [Fact] public void PartialCoverageInheritsMainEmployeeAmountAndKeepsItEditable()
    {
        var f=Fixture();f.Rules.Rules.RemoveAt(1);var result=Run(f);Complete(result);
        Assert.Equal(7645.16m,result.Lines.Single(l=>l.Code=="HRA").Earned);Assert.Equal(39145.16m,result.Net);
        Assert.Equal(9000,result.ComponentInputs!["2"]);Assert.Empty(result.LocationComponentIds!);
    }
    [Theory][InlineData("0","0",0)][InlineData("0","BASIC*10%",1600)]
    public void ExplicitZeroOverridesEmployeeAmounts(string a,string b,decimal expected)
    {
        var f=Fixture();f.Rules.Rules[0].Formula=a;f.Rules.Rules[1].Formula=b;var result=Run(f);Complete(result);
        Assert.Equal(expected,result.Lines.Single(l=>l.Code=="HRA").Earned);
    }
    [Fact] public void FullyOverriddenInputsIgnoreUnusedConflictingEmployeeAliases()
    {
        var f=Fixture();f.Request.AmountOverrides["HRA"]=600;f.Rules.Rules.ForEach(r=>r.Formula="0");
        var result=Run(f);Complete(result);Assert.Equal(0,result.Lines.Single(l=>l.Code=="HRA").Earned);Assert.Null(result.ComponentInputs!["2"]);
        f.Rules.Rules.RemoveAt(1);Assert.Contains(Run(f).Issues,i=>i.Message.Contains("conflicting employee input aliases"));
    }
    [Fact] public void BlankFormulaUsesOptionalCategoryThenMainAndDoesNotMeanZero()
    {
        var f=Fixture();f.Rules.Rules[0].Formula=" ";f.Rules.Locations=[new(){WorkLocationId=1,CityCategory="Metro"}];
        f.Rules.Rules.Add(Rule("metro","2",null,"BASIC*30%","Metro"));var result=Run(f);Complete(result);
        Assert.Equal(6100,result.Lines.Single(l=>l.Code=="HRA").Earned);
        f.Rules.Rules.RemoveAt(2);result=Run(f);Complete(result);Assert.Equal(5954.84m,result.Lines.Single(l=>l.Code=="HRA").Earned);
    }
    [Fact] public void ClearingLastLegacyCellInNewModeInheritsMainButOldDocumentsRemainStrict()
    {
        var f=Fixture();f.Rules.Rules.Clear();f.Rules.Bindings=[new(){TemplateId="Main",ComponentId="2",Source="LocationRule",Scope="PerLocation"}];
        var result=Run(f);Complete(result);Assert.Equal(9000,result.Lines.Single(l=>l.Code=="HRA").Earned);
        f.Rules.FormulaRulesEnabled=false;Assert.Contains(Run(f).Issues,i=>i.Message.Contains("no salary rule"));
    }
    [Fact] public void AutomaticFormulaIgnoresOldTemplateSourceAndScopeBinding()
    {
        var f=Fixture();f.Rules.Bindings=[new(){TemplateId="Main",ComponentId="2",Source="Template",Scope="Monthly"}];
        var result=Run(f);Complete(result);Assert.Equal(4600,result.Lines.Single(l=>l.Code=="HRA").Earned);
    }
    [Theory][InlineData(null)][InlineData("Template")][InlineData("LocationRule")]
    public void UnusedNumericExactDoesNotHideNewCategoryFormulaButBoundNumericRetainsUnits(string? source)
    {
        var f=Fixture();f.Rules.Rules=[new(){Id="old",ComponentId="2",WorkLocationId=1,CalculationType="MonthlyAmount",Value=500},Rule("metro","2",null,"BASIC*20%","Metro")];
        f.Rules.Locations=[new(){WorkLocationId=1,CityCategory="Metro"}];
        if(source is not null) f.Rules.Bindings=[new(){TemplateId="Main",ComponentId="2",Source=source,Scope="PerLocation"}];
        Assert.Equal(source=="LocationRule"?"MonthlyAmount":"Formula",LocationSalaryRules.Resolve(f.Rules,"Main","2",1)!.Rule.CalculationType);
    }
    [Fact] public void DailyExpressionUsesDependencyThenMultipliesLocationDaysOnceIncludingZero()
    {
        var f=Fixture();Replace(f,"2",Component("2","HRA","Daily Rate",priority:20));f.Rules.Rules[0].Formula="BASIC/310+5";f.Rules.Rules[1].Formula="100";
        var result=Run(f);Complete(result);Assert.Equal(3175,result.Lines.Single(l=>l.Code=="HRA").Earned);
        f.Rules.Rules[1].Formula="0";result=Run(f);Complete(result);Assert.Equal(1575,result.Lines.Single(l=>l.Code=="HRA").Earned);
        f.Rules.Rules.RemoveAt(1);f.Request.AmountOverrides.Remove("2");result=Run(f);Complete(result);Assert.Equal(1575,result.Lines.Single(l=>l.Code=="HRA").Earned);
    }
    [Fact] public void DailyFormulaCannotApplyAttendanceTwice()
    {
        var f=Fixture();Replace(f,"2",Component("2","HRA","Daily Rate",priority:20));f.Rules.Rules.ForEach(r=>r.Formula="100*PAYABLE_DAYS");
        Assert.Contains(Run(f).Issues,i=>i.Message.Contains("daily rate",StringComparison.OrdinalIgnoreCase));
    }
    [Theory][InlineData("Fixed Amount","1000",1000)][InlineData("Formula","0",1000)][InlineData("Formula","0",0)]
    public void MonthlyLiteralInheritedEmployeeInputAndEqualLocationValueAreAppliedOnce(string type,string main,decimal value)
    {
        var f=Fixture();Replace(f,"4",Component("4","RECOVERY",type,main,"Deduction",false,40));f.Request.AmountOverrides["4"]=value;
        f.Rules.Rules.Add(Rule("rec","4",1,value.ToString(System.Globalization.CultureInfo.InvariantCulture)));var result=Run(f);Complete(result);
        Assert.Equal(value,result.Deductions);Assert.Equal(value,result.Lines.Single(l=>l.Code=="RECOVERY").Monthly);
        f.Request.LocationInputs!.Reverse();result=Run(f);Complete(result);Assert.Equal(value,result.Deductions);
    }
    [Fact] public void MonthlyManualFormulaZeroRetainsEmployeeAmountWithoutLocationOverride()
    {
        var f=Fixture();Replace(f,"4",Component("4","RECOVERY","Formula","0","Deduction",false,40));f.Request.AmountOverrides["4"]=1000;
        var result=Run(f);Complete(result);Assert.Equal(1000,result.Deductions);
        f.Rules.Rules.Add(Rule("rec","4",1,"0"));result=Run(f);Assert.False(result.Complete);Assert.Contains(result.Issues,i=>i.Message.Contains("monthly amounts differ"));
    }
    [Fact] public void MonthlyEarnedBaseFormulaUsesCombinedPaidBaseAndShowsTheSameMonthlyResult()
    {
        var f=Fixture();f.Request.LocationInputs=[new(1,9,9),new(2,10,10)];f.Request.PresentDays=f.Request.PayableDays=19;
        f.Rules.Rules.AddRange([Rule("r-a","4",1,"ROUND(BASIC_EARNED*5%,0)"),Rule("r-b","4",2,"ROUND(BASIC_EARNED*5%,0)")]);
        var result=Run(f);Complete(result);Assert.Equal(950,result.Deductions);Assert.Equal(950,result.Lines.Single(l=>l.Code=="RECOVERY").Monthly);
    }
    [Fact] public void MonthlyRawBaseVarianceAndDifferentFormulasRequireReview()
    {
        var f=Fixture();f.Rules.Rules.AddRange([Rule("b-a","1",1,"30000"),Rule("b-b","1",2,"10000"),Rule("r-a","4",1,"IF(BASIC>=25000,100,0)"),Rule("r-b","4",2,"IF(BASIC>=25000,100,0)")]);
        Assert.Contains(Run(f).Issues,i=>i.Message.Contains("raw monthly base"));
        f.Rules.Rules[^1].Formula="200";Assert.Contains(Run(f).Issues,i=>i.Message.Contains("once per month"));
    }
    [Fact] public void LocationFormulaCanUseOneCommonFixedMonthlyBasicButNotDynamicMonthlyEarnings()
    {
        var f=Fixture();Replace(f,"1",Component("1","BASIC",proRata:false));var result=Run(f);Complete(result);
        Assert.Equal(31000,result.Lines.Single(l=>l.Code=="BASIC").Earned);Assert.Equal(4600,result.Lines.Single(l=>l.Code=="HRA").Earned);
        f.Rules.Rules.AddRange([Rule("b-a","1",1,"30000"),Rule("b-b","1",2,"10000")]);
        result=Run(f);Assert.False(result.Complete);Assert.Contains(result.Issues,i=>i.Message.Contains("common fixed monthly earning"));
        f.Rules.Rules.RemoveRange(2,2);Replace(f,"1",Component("1","BASIC","Formula","GROSS_EARNED*50%",proRata:false));f.Request.AmountOverrides.Remove("1");
        result=Run(f);Assert.False(result.Complete);Assert.Contains(result.Issues,i=>i.Message.Contains("common fixed monthly earning"));
    }
    [Fact] public void DifferentLocationsDoNotCreateOneFalseUnionCycleButActualEffectiveCycleIsRejected()
    {
        var f=Fixture();f.Rules.Rules=[Rule("h-a","2",1,"BASIC*20%"),Rule("b-b","1",2,"HRA*2")];
        var result=Run(f);Complete(result);
        f.Rules.Rules.Add(Rule("h-b","2",2,"BASIC*10%"));result=Run(f);Assert.False(result.Complete);Assert.Contains(result.Issues,i=>i.Message.Contains("Circular"));
    }
    [Theory][InlineData("HRA*10%","circular")][InlineData("BASIC+BOGUS","BOGUS")][InlineData("PHONE_EARNED*10%","attendance")]
    public void InvalidEffectiveDependenciesAreRejected(string formula,string message)
    {
        var f=Fixture();f.Rules.Rules.ForEach(r=>r.Formula=formula);var result=Run(f);Assert.False(result.Complete);
        Assert.Contains(result.Issues,i=>i.Message.Contains(message,StringComparison.OrdinalIgnoreCase));
    }
    [Fact] public void RulesForAbsentComponentsDoNotAddComponentsOrBreakMain()
    {
        var f=Fixture();f.Rules.Rules.Add(Rule("other","999",1,"BOGUS"));var result=Run(f);Complete(result);Assert.Equal(4,result.Lines.Count);
        f.Request.Snapshot=f.Request.Snapshot! with{Components=f.Request.Snapshot.Components.Where(c=>c.Id!="3").ToList(),Lines=f.Request.Snapshot.Lines.Where(l=>l.ComponentId!="3").ToList()};
        f.Request.AmountOverrides.Remove("3");f.Rules.Rules[0].Formula="PHONE*10%";Assert.Contains(Run(f).Issues,i=>i.Message.Contains("PHONE"));
    }
    [Fact] public void FullyOverriddenMainCtcDependencyDoesNotDemandUnusedAnnualTargetButPartialDoes()
    {
        var f=Fixture();Replace(f,"1",Component("1","BASIC","Formula","GROSS*50%"));f.Request.AnnualCtc=null;f.Request.AmountOverrides.Remove("1");
        f.Rules.Rules.AddRange([Rule("b-a","1",1,"1000"),Rule("b-b","1",2,"1000")]);var result=Run(f);Complete(result);Assert.Equal(1000,result.Lines.Single(l=>l.Code=="BASIC").Earned);
        f.Rules.Rules.RemoveAt(3);result=Run(f);Assert.Contains(result.Issues,i=>i.Component=="CTC");
    }
    [Fact] public void FullyConvertedLegacyOperandCanRemainInSavedMainUntilItIsEdited()
    {
        var f=Fixture();Replace(f,"2",Component("2","HRA","Formula","BASIC*LOCATION_HRA_RATE/100",priority:20));
        var result=Run(f);Complete(result);Assert.Equal(4600,result.Lines.Single(l=>l.Code=="HRA").Earned);
        Assert.Contains("LOCATION_HRA_RATE",f.Request.Snapshot!.Components.Single(c=>c.Id=="2").Formula);
    }
    [Fact] public void ClientAndWorkLocationOwnershipCannotBeBypassedByFormulaRules()
    {
        var f=Fixture();f.Rules.ClientId=12;Assert.Throws<InvalidOperationException>(()=>Run(f));f.Rules.ClientId=11;f.Locations[2].ClientId=12;
        Assert.Contains(Run(f).Issues,i=>i.Message.Contains("belonging to this client"));
    }
    [Theory][InlineData("ROUND(BASIC*20%,0)",true)][InlineData("IF(BASIC>=25000,125,BASIC*0.5%)",true)][InlineData("0",true)][InlineData(" ",true)]
    [InlineData("BOGUS*10%",false)][InlineData("BASIC*LOCATION_HRA_RATE",false)][InlineData("ROUND(BASIC",false)][InlineData("HRA_EARNED*10%",false)]
    public void ConfigUsesNormalFormulaSyntaxAndKnownActiveComponentTokens(string expression,bool valid)
    {
        var f=Fixture();var setup=JsonSerializer.Serialize(new{salaryComponents=f.Request.Snapshot!.Components.Select(c=>new{id=c.Id,code=c.Code,name=c.Code,active=true}),salaryStructures=Array.Empty<object>()});
        var request=new SaveLocationSalaryRulesRequest{FormulaRulesEnabled=true,Rules=[Rule("test","2",1,expression)]};
        if(valid)LocationSalaryRules.Validate(request,11,setup,[1,2]);else Assert.ThrowsAny<Exception>(()=>LocationSalaryRules.Validate(request,11,setup,[1,2]));
        Assert.True(LocationSalaryRules.ReferencesComponent(new(){Rules=[Rule("test","2",1,"BASIC_EARNED*20%")]},"1","BASIC"));
    }
}
