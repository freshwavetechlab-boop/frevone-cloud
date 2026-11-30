namespace Payroll.API.Models;

public sealed record RecruitmentOfferReleaseIntent(bool RequiresApproval, string CandidateEmail, string FileName, long FileSizeBytes);
