import type { AttachmentAttribute, AttachmentFieldConfiguration } from '../types/payroll'

export const defaultAttachmentAttribute: AttachmentAttribute = {
  id: 0, clientId: 0, clientName: 'Global', attributeCode: '', attributeName: '', description: '', dataClassification: 'Internal',
  requiresDocumentNumber: false, requiresIssueDate: false, requiresExpiryDate: false, isActive: true,
}

export const defaultAttachmentConfiguration: AttachmentFieldConfiguration = {
  id: 0, clientId: 0, clientName: 'Global', attachmentAttributeId: 0, attributeCode: '', attributeName: '', dataClassification: 'Internal',
  requiresDocumentNumber: false, requiresIssueDate: false, requiresExpiryDate: false, moduleCode: 'EMPLOYEE',
  formCode: 'EMPLOYEE_CREATE_EDIT', sectionCode: 'DOCUMENTS', fieldKey: '', fieldLabel: '', helpText: '', isRequired: false,
  allowMultiple: false, minimumFileCount: 0, maximumFileCount: 1, allowedExtensionsJson: '["pdf","jpg","jpeg","png"]',
  allowedMimeTypesJson: '["application/pdf","image/jpeg","image/png"]', maximumFileSizeBytes: 5 * 1024 * 1024, maximumTotalSizeBytes: null,
  ownerCanView: true, ownerCanUpload: false, ownerCanReplace: false, ownerCanDelete: false, requiresVerification: false,
  versioningEnabled: true, requirementScope: 'NewEntitiesOnly', displayOrder: 100, effectiveFromUtc: null, effectiveUntilUtc: null, isActive: true,
}
