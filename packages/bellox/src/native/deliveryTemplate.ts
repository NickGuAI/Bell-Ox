/** Native project page follows hub/template/4-project-page.md's sections.
 * Runtime paths and provider IDs remain in the private route, not in Docs. */
export function projectPage(projectId: string, title: string): string {
  return `PM: ${title} PM.\nProject: ${projectId}\n\nProject Level Rules\nFollow the Hub's Global Rules.\n\nInbox\nNone.\n\nMessage to post\nNone.\n\nWorkstreams\n\nWorkstream-1\noutcome\nDefine the project's outcome with the PM.\ncontext\nThe originating Projects comment.\ntodos\nNone.\nwork-items\nReview\nNone.\nIn Flight\nNone.\nCompleted\nNone.\nNot started\nAdd a comment here to give this project's PM a task.`;
}
export function projectPageRequests(projectId: string, title: string, tabId: string): object[] {
  const text = projectPage(projectId, title);
  const requests: object[] = [{ insertText: { location: { tabId, index: 1 }, text } }];
  const headings = new Map([
    ['Project Level Rules', 'HEADING_3'], ['Inbox', 'HEADING_3'], ['Message to post', 'HEADING_3'],
    ['Workstreams', 'HEADING_3'], ['Workstream-1', 'HEADING_4'],
  ]);
  let index = 1;
  for (const line of text.split('\n')) {
    const namedStyleType = headings.get(line);
    if (namedStyleType) requests.push({ updateParagraphStyle: { range: { tabId, startIndex: index, endIndex: index + line.length }, paragraphStyle: { namedStyleType }, fields: 'namedStyleType' } });
    index += line.length + 1;
  }
  return requests;
}
