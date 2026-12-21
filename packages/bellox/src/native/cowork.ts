/** Cowork is a distinct desktop surface; Claude Code sessions are not Cowork
 * identities. Revisit this capability when Anthropic documents provisioning.
 */
export const COWORK_DESKTOP_SUPPORT = {
  status: 'blocked' as const,
  reason: 'No documented public interface was found to create, name and resume Cowork identities from setup. Claude Code is not a substitute.',
  supportedForm: 'Cowork projects have names, instructions and memory, and are created in the app.',
  source: 'https://support.claude.com/en/articles/14116274-organize-your-tasks-with-projects-in-claude-cowork',
};
