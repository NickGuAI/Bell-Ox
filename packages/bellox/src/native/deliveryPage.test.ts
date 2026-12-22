import { HUB_LAYOUT } from '../google/hubTemplate.js';
import { describe, expect, it } from 'vitest';
import { projectPage, projectPageRequests } from './deliveryTemplate.js';
import { assertPageLabels, emptyProjectPage, pageText, projectsOverviewRequests, projectReviewRequests, projectTabLink, projectThreadLink } from './deliveryPage.js';
import { applyPresentationRequest, projectsTab, textTab } from './deliveryPage.testSupport.js';

const source = { url: projectThreadLink('hub-test', 'projects', 'comment-test') };
const project = { tabId: 'assigned-tab', title: 'Sample 🚀' };
const template = HUB_LAYOUT.find(page => page.title === 'template')!;
function filledPage() {
  const tab = textTab(project.tabId, project.title, '\n');
  for (const request of projectPageRequests('sample', project.title, project.tabId, source)) applyPresentationRequest(tab, request);
  return tab;
}

describe('native project presentation', () => {
  it('uses the approved Docs presets for numbered workstreams and bulleted page sections', () => {
    const requests = projectPageRequests('sample', project.title, project.tabId, source);
    const lists = requests.filter(request => 'createParagraphBullets' in request);
    const groups: string[] = [];
    let previous: string | undefined;
    for (const line of template.lines) {
      if (line.bulletPreset && line.bulletPreset !== previous) groups.push(line.bulletPreset);
      previous = line.bulletPreset;
    }
    expect(lists).toMatchObject(groups.reverse().map(bulletPreset => ({
      createParagraphBullets: { range: { tabId: project.tabId }, bulletPreset },
    })));
  });

  it('keeps the actual template sections and work-item nesting, without the session placeholder', () => {
    const tab = filledPage();
    expect(pageText(tab).trimEnd()).toBe(projectPage('sample', project.title, source));
    const headings = template.lines.filter(line => /^HEADING_/.test(String(line.paragraphStyle?.namedStyleType)))
      .map(line => line.text === '<Workstream name>' ? project.title : line.text);
    for (const heading of headings) expect(pageText(tab)).toContain(heading);
    const paragraphs = tab.documentTab.body.content;
    const review = paragraphs.findIndex((block: { paragraph: { elements: { textRun: { content: string } }[] } }) =>
      block.paragraph.elements.map(element => element.textRun.content).join('') === 'Review\n');
    const sourceReview = template.lines.findIndex(line => line.text.trim() === 'Review');
    expect(paragraphs[review].paragraph.bullet.nestingLevel).toBe(template.lines[sourceReview]!.depth);
    expect(paragraphs[review + 1].paragraph.bullet.nestingLevel).toBe(template.lines[sourceReview + 1]!.depth);
    expect(paragraphs[review].paragraph.paragraphStyle).toMatchObject(template.lines[sourceReview]!.paragraphStyle ?? {});
    expect(paragraphs[review].paragraph.elements[0].textRun.textStyle).toMatchObject(template.lines[sourceReview]!.textStyle ?? {});
    expect(projectReviewRequests(tab, source.url)).toEqual([]);
    expect(pageText(tab)).toMatch(/^PM: Sample 🚀 PM\. PM Doc: Pending setup\.\nProject: sample\n/);
    expect(pageText(tab)).toContain('Project Level Rules\nNone.\n');
    expect(pageText(tab)).toContain('Message to post\nNone.\n');
    expect(pageText(tab)).toContain('Workstreams\nSample 🚀\noutcome\nNone.\ncontext\nOriginal thread\ntodos\nNone.\n');
    expect(pageText(tab)).toContain('In Flight\nNone.\nCompleted\nNone.\nNot started\nNone.');
    expect(pageText(tab)).not.toMatch(/session|<[^>]*>|as a link/);
    const actualLinks = paragraphs.flatMap((block: { paragraph: { elements: { textRun: { textStyle?: { link?: { url: string } } } }[] } }) =>
      block.paragraph.elements.flatMap(element => element.textRun.textStyle?.link ? [element.textRun.textStyle.link.url] : []));
    expect(actualLinks).toEqual([source.url, source.url]);
  });

  it('links the exact UTF-16 title range to the actual assigned tab under the list heading', () => {
    const tab = projectsTab();
    const requests = projectsOverviewRequests({ tabs: [tab] }, 'hub-test', project);
    expect(requests.filter(request => 'createParagraphBullets' in request)).toMatchObject([
      { createParagraphBullets: { range: { tabId: 'projects' }, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } },
    ]);
    for (const request of requests) applyPresentationRequest(tab, request);
    const row = tab.documentTab.body.content.find((block: { paragraph: { elements: { textRun: { content: string } }[] } }) =>
      block.paragraph.elements.map(element => element.textRun.content).join('').startsWith(project.title));
    expect(row.paragraph.elements[0].textRun).toEqual({ content: project.title, textStyle: { link: { url: projectTabLink('hub-test', project.tabId) } } });
    expect(pageText(tab)).toContain('Inbox\nNone.\nMessage to post\nNone.');
    expect(projectsOverviewRequests({ tabs: [tab] }, 'hub-test', project)).toEqual([]);
  });

  it('retains anchored placeholders, unrelated rows, and existing edited linked rows on retry', () => {
    const tab = projectsTab();
    tab.documentTab.commentAnchors = { 'anchor-owner': { startIndex: 46, endIndex: 51 } };
    const before = structuredClone(tab.documentTab.commentAnchors);
    const requests = projectsOverviewRequests({ tabs: [tab] }, 'hub-test', project);
    expect(JSON.stringify(requests)).not.toContain('deleteContentRange');
    for (const request of requests) applyPresentationRequest(tab, request);
    expect(pageText(tab)).toContain('None.');
    expect(tab.documentTab.commentAnchors).toEqual(before);
    const row = tab.documentTab.body.content.find((block: { paragraph: { elements: { textRun: { content: string } }[] } }) =>
      block.paragraph.elements.some(element => element.textRun.content === project.title));
    row.paragraph.elements[0].textRun.content = 'Owner renamed the project';
    const snapshot = structuredClone(tab);
    expect(projectsOverviewRequests({ tabs: [tab] }, 'hub-test', project)).toEqual([]);
    expect(tab).toEqual(snapshot);
  });

  it('refuses an ambiguous list, missing heading or a colliding human row without changing it', () => {
    expect(() => projectsOverviewRequests({ tabs: [projectsTab(), projectsTab()] }, 'hub-test', project)).toThrow();
    expect(() => projectsOverviewRequests({ tabs: [textTab('projects', 'Projects', 'My own layout\n')] }, 'hub-test', project)).toThrow();
    const tab = projectsTab();
    const heading = tab.documentTab.body.content[2];
    applyPresentationRequest(tab, { insertText: { location: { tabId: 'projects', index: heading.endIndex }, text: `${project.title} — owner entry\n` } });
    const snapshot = structuredClone(tab);
    expect(() => projectsOverviewRequests({ tabs: [tab] }, 'hub-test', project)).toThrow();
    expect(tab).toEqual(snapshot);
  });

  it('adds only a static Review pointer to a legacy page and preserves its content', () => {
    const tab = textTab('legacy', 'Legacy', 'Project: sample\nWorkstream-1\nReview\nOwner notes\nIn Flight\nWorking\nCompleted\nNone.\n');
    tab.documentTab.commentAnchors = { 'owner-note': {} };
    const requests = projectReviewRequests(tab, source.url);
    expect(JSON.stringify(requests)).not.toMatch(/deleteContentRange|replaceAllText|add_comment_reply/);
    for (const request of requests) applyPresentationRequest(tab, request);
    expect(pageText(tab)).toContain('Review\nResponses and results: original thread.\nOwner notes\n');
    expect(pageText(tab)).toContain('In Flight\nWorking\n');
    expect(projectReviewRequests(tab, source.url)).toEqual([]);
    expect(tab.documentTab.commentAnchors).toEqual({ 'owner-note': {} });
  });

  it('never treats an anchored or image-only page as empty', () => {
    const tab = textTab('new', 'New', '\n');
    expect(emptyProjectPage(tab)).toBe(true);
    tab.documentTab.commentAnchors = { 'existing-comment': {} };
    expect(emptyProjectPage(tab)).toBe(false);
    tab.documentTab.commentAnchors = {};
    tab.documentTab.body.content[0].paragraph.elements.unshift({ inlineObjectElement: { inlineObjectId: 'image' } });
    expect(emptyProjectPage(tab)).toBe(false);
  });

  it('rejects unsafe page labels and URL-encodes Google identifiers', () => {
    for (const title of ['Secret\nheading', 'Read file://private', 'localhost', 'password=value']) {
      expect(() => assertPageLabels('sample', title)).toThrow();
    }
    expect(projectThreadLink('hub-test', 'tab one', 'comment&other')).toBe('https://docs.google.com/document/d/hub-test/edit?tab=tab%20one&disco=comment%26other');
  });
});
