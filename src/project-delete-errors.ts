export const PROJECT_DELETE_ERRORS = {
  saveSessions: 'Could not save sessions before deleting the space',
  restored: 'Could not delete the space. Its sessions stayed in the space.',
  partial: 'Space deletion partly completed. Its sessions left the space. The space still exists.',
} as const;
