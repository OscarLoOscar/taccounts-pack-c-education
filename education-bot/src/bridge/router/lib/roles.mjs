/**
 * A client member is a plain client_user inside a bound WhatsApp group.
 * Company staff roles (viewer/accountant/company_admin/platform_admin) are
 * deliberately excluded: they resolve to a higher role and keep their own
 * permission set.
 */
export function isClientMember({ isGroup, groupActor, companyRole }) {
  return Boolean(
    isGroup &&
      groupActor?.found === true &&
      companyRole === 'client_user',
  );
}

/**
 * Upload filing (file/confirm/skip/edit/match) is available to company staff
 * and to client group members, per the client self-service policy.
 */
export function isUploadFiler({ privileged, groupRole }) {
  return Boolean(
    privileged ||
      [
        'they_admin',
        'we_super_admin',
        'accountant',
        'client_user',
      ].includes(groupRole),
  );
}
