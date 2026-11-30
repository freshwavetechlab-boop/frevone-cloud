# Employee Sanitization

Employee Master keeps its existing layout and bulk import flow. **Bulk tools → Employee Sanitization** compares an uploaded list with the selected client's employees before any changes are saved.

1. Select the client and upload/map the client list through the existing employee bulk tools. Review the list date. The comparison initially treats the file as a partial list.
2. Review **Existing**, **New**, **Conflicts** and **Returning**. The cards filter the comparison table. A name hint is not an employee identity; resolve conflicting identifiers through the existing identity review.
3. Choose **Review add / update** to continue through the existing bulk employee review. New employees use the existing onboarding fields and validations. Returning employees require the existing dated **Rehire** action rather than another employee record.
4. To review employees absent from a complete client snapshot, confirm **This file contains this client's complete employee list for the selected date**. **Missing from file** means absent from that upload, not already resigned. A partial list never creates a missing-employee resignation cohort.
5. Select the genuinely missing employees and choose **Review resignation**. The normal resignation review suggests each employee's saved paid payroll cycle end when an unambiguous frozen cycle is available. Review the dates; apply a common last working date to the selected rows or edit individual dates. When no reliable paid-cycle date exists, enter the reviewed date manually. Existing bulk resignation accepts up to 1,000 employees at once.

For example, a current eligible roster of 500 compared with 498 uploaded employees can produce **495 Existing, 3 New and 5 Missing**. The three new rows are part of the uploaded file, while the five missing employees are part of the current roster. They are different populations and should not be added as one file-row total.

Blank codes for uniquely identified existing employees can be recovered from Employee Master. A verified new row can receive the next available code using the selected client prefix, with current active/inactive and uploaded codes reserved. Existing supplied codes are retained. The updated workbook is compared again before use; code suggestions alone do not create employees or waive identity review.

The comparison does not save employee records, change salary assignments or run payroll. Resolving duplicate rows in the working preview retains the compare-only Client list flow; it must not turn the next confirmation into an employee import. Add/update and resignation are separate reviewed actions. If an import creates or changes employees, compare the current list again before resigning missing employees. A resignation records the dated employment action and retains payroll history; it does not delete the employee or previous payslips.

Identity review suspends the comparison drawer instead of stacking a second open workflow behind it. Cancel returns to the same resolved workbook, full-list declaration and selection. Edit uploaded rows closes the comparison before showing the editable preview; confirming an import closes the comparison session. Navigation does not save or delete records.

The comparison and mapper have distinct React sibling keys even while a drawer is closed. Reusing their scope key can leave orphaned comparison portals after Review → Cancel → Edit, despite correct open-state flags. Regression checks cover sibling identity as well as callbacks; live retesting must check the visible dialog count and that a preview cell can receive an edit, without confirming an import.

## Scope and freshness

Preview requires employee-management permission and access to the selected active client. It accepts a flat employee worksheet of up to 5,000 rows. Full-list resignation is unavailable while identities, duplicates, returning employees or employee codes remain unresolved. Candidate identities are protected from being mistaken for missing employees.

The absence review is bound to its operator, client, reviewed file, list date and current identity/employment snapshot. Resignation rechecks the roster under the normal client lock and accepts only selected IDs from the reviewed missing cohort. Employee edits, new hires, exits or rehires can make the comparison stale; refresh instead of reusing an old missing list. A successful confirmation consumes the absence review. Expired or unavailable reviews require a fresh comparison.

Paid-cycle suggestions use saved regular payroll evidence, not a guessed month end, payment date or today's mutable attendance policy. Payroll/attendance and employment-date protections are checked again when saving the exit. A complete-list checkbox is an operator's scope confirmation, not automatic proof that every uploaded identity or last working date is correct.

## Isolated regression coverage

`EmployeeRosterReconciliationTests` covers the 500/498 example, a 5,000-person roster, partial lists, duplicate targets/codes, inactive and due exits, actual shared identity preflight conflicts and name hints, incomplete CTC onboarding review kept separate from identity classification, code recovery/generation, identity/lifecycle hash changes, scoped permissions and absence-proof selection constraints. The tests use synthetic employees and do not save application data. Paid-cycle/exit tests and frontend workflow checks are maintained with their respective implementations.
