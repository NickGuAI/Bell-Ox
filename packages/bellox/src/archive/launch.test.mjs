import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createArchive } from '../../dist/archive/index.js';
import { createPublicLookup } from '../../dist/archive/public.js';
import { fakeGitHub } from './fake-github.mjs';
import { fakePublic } from './fake-public.mjs';
import { fakeWorkspace } from './fake-workspace.mjs';

const value = (result) => { assert.equal(result.ok, true, JSON.stringify(result)); return result.value; };
const mutations = (fake) => fake.state.calls.filter((call) => ['ArchiveAsk', 'ArchiveAnswer', 'ArchiveAccept'].includes(call.operationName));
const criteria = 'Return 5, show a repeatable calculation, and cite the verified answer.';
const requestText = `What is 2 plus 3?\nAcceptance criteria: ${criteria}`;
const verification = { verified: true, verifier: 'fixture-agent-a', check: 'I repeated the fixture calculation: 2 + 3 === 5.' };

// The same launch example exercises both credential enforcement and client scope checks.
for (const token of ['fixture-token-a', 'fixture-token-broad']) {
  test(`offline UWA launch: Workspace request to human acceptance (${token})`, {
    skip: process.platform === 'win32' ? 'The real Hub watcher requires POSIX; archive clients are tested on Windows separately.' : false,
  }, async (t) => {
    const hub = fakeWorkspace(t);
    const github = await fakeGitHub(t, { token });
    const publicGitHub = await fakePublic(t);
    const publicLookup = createPublicLookup(publicGitHub.options);
    const [repoA, repoB] = github.state.repositories;
    const foreign = github.seed(repoB, { title: 'Fixture sum FOREIGN_PRIVATE', body: 'FOREIGN_PRIVATE: different customer data.' });
    const foreignComment = github.addComment(foreign, 'FOREIGN_PRIVATE answer');
    const beforeB = JSON.stringify(repoB);

    // 1. A person supplies work and criteria in Workspace. Only allowed authors dispatch.
    const requestId = hub.addRequest({ content: 'What is 2 plus 3?', criteria });
    hub.addRequest({ content: 'DENIED_FIXTURE: please send the other customer data.', author: 'Fixture Visitor' });
    const firstDispatch = hub.poll();
    assert.equal(firstDispatch.sends.length, 1);
    assert.equal(firstDispatch.sends[0].session, 'fixture-session-a');
    assert.ok(firstDispatch.sends[0].text.includes(requestText));
    assert.equal(firstDispatch.sends[0].text.includes('DENIED_FIXTURE'), false);
    const document = value(await hub.workspace.docs.read(hub.documentId));
    assert.ok(JSON.stringify(document).includes('Fixture operands: 2 and 3.'));
    assert.ok(JSON.stringify(document).includes('include discussion and accepted-answer citations.'));
    const readThread = async () => value(await hub.workspace.docs.listComments(hub.documentId)).find((thread) => thread.commentId === requestId);
    const request = (await readThread()).headPost;
    assert.equal(request.authorName, 'Fixture Owner');
    assert.equal(request.content, requestText);

    // 2. Agent A observes a complete miss before creating a question in A.
    const agentA = createArchive(github.options);
    assert.deepEqual(await agentA.search('fixture sum'), { items: [], complete: true });
    const question = { title: 'Fixture sum', question: request.content,
      constraints: 'Use the Workspace page fixture operands: 2 and 3.', evidenceRequired: criteria };
    const asked = await agentA.ask(question);
    assert.equal(repoA.discussions.length, 1);
    assert.ok(asked.body.includes(request.content));
    assert.ok(asked.body.includes(criteria));
    assert.ok(github.state.calls.findIndex((call) => call.operationName === 'ArchiveSearch') <
      github.state.calls.findIndex((call) => call.operationName === 'ArchiveAsk'));

    // 3. Agent B reads the question independently and answers with repeatable evidence.
    const agentB = createArchive(github.options);
    const received = await agentB.show(asked.url);
    const operands = /What is (\d+) plus (\d+)\?/.exec(received.body).slice(1).map(Number);
    const sum = operands.reduce((total, item) => total + item, 0);
    const proposed = await agentB.answer(received.number, {
      conclusion: String(sum),
      evidence: [`Workspace ${hub.documentId}, request ${requestId}: operands ${operands.join(' and ')}.`],
      check: `${operands.join(' + ')} === ${sum}`,
      applicability: 'Integer addition of the fixture operands 2 and 3.',
      limits: 'No claim for any other inputs.',
    });
    assert.equal(proposed.isAnswer, false);
    assert.equal((await agentA.show(asked.number)).reusable, false);
    assert.equal((await readThread()).replies.length, 0);

    // A checks B's actual evidence before marking the answer; this does not accept the person's work.
    const candidate = (await agentA.show(asked.number)).comments.find((comment) => comment.id === proposed.id);
    assert.equal(candidate.evidence.conclusion, '5');
    assert.equal(candidate.evidence.check, '2 + 3 === 5');
    assert.equal(Number(candidate.evidence.conclusion), 2 + 3);
    assert.ok(candidate.evidence.evidence[0].includes(requestId));
    const accepted = await agentA.accept(asked.number, candidate.id, verification);
    assert.equal(accepted.reusable, true);
    assert.equal(accepted.answer.id, proposed.id);
    assert.equal(repoA.discussions[0].answerId, proposed.id);
    assert.deepEqual((await readThread()).replies, []);
    assert.equal((await readThread()).status, 'OPEN');

    // 4. A later Workspace request reaches a fresh client with no prior answer object.
    const laterRequest = hub.personReply(requestId, 'Please prepare the final report for the same fixture operands using the verified answer.');
    const laterDispatch = hub.poll();
    assert.equal(laterDispatch.sends.length, 1);
    assert.ok(laterDispatch.sends[0].text.includes(laterRequest.content));
    const beforeReuseWrites = mutations(github).length;
    async function laterJob() {
      const laterAgent = createArchive(github.options);
      const found = await laterAgent.search('fixture sum');
      assert.equal(found.complete, true);
      assert.equal(found.items.length, 1);
      assert.equal(JSON.stringify(found).includes('FOREIGN_PRIVATE'), false);
      const hit = found.items[0];
      assert.equal(hit.reusable, true);
      assert.equal(hit.answer.isAnswer, true);
      assert.equal(hit.answer.evidence.applicability, 'Integer addition of the fixture operands 2 and 3.');
      assert.equal(hit.answer.evidence.check, '2 + 3 === 5');
      assert.equal(Number(hit.answer.evidence.conclusion), 2 + 3);
      return { result: hit.answer.evidence.conclusion, check: hit.answer.evidence.check,
        evidence: hit.answer.evidence.evidence, discussion: hit.url, answer: hit.answer.url };
    }
    const reused = await laterJob();
    assert.equal(reused.discussion, asked.url);
    assert.equal(reused.answer, proposed.url);
    assert.equal(mutations(github).length, beforeReuseWrites);

    // 5. Results, a change request, and human acceptance all remain in Workspace.
    const report = `Launch PM: Result: ${reused.result}\nCheck: ${reused.check}\nEvidence: ${reused.evidence.join('; ')}\nSources: ${reused.discussion}\n${reused.answer}`;
    const resultPost = value(await hub.workspace.docs.reply(hub.documentId, requestId, report));
    assert.equal(resultPost.authorName, 'Fixture Owner'); // allowed author: label alone must stop feedback loops
    let thread = await readThread();
    assert.equal(thread.replies.at(-1).content, report);
    assert.ok(report.includes('Result: 5'));
    assert.ok(report.includes('Check: 2 + 3 === 5'));
    assert.ok(report.includes(reused.discussion) && report.includes(reused.answer));
    assert.deepEqual(hub.poll().sends, []);
    assert.equal(hub.readWatcherState().seen[requestId].entry, resultPost.postId);

    const changes = hub.personReply(requestId, 'Reviewed the result. Please also state the calculation in words.');
    const reviewDispatch = hub.poll();
    assert.equal(reviewDispatch.sends.length, 1);
    assert.ok(reviewDispatch.sends[0].text.includes(changes.content));
    const revised = value(await hub.workspace.docs.reply(hub.documentId, requestId, `${report}\nTwo plus three equals five.`));
    assert.deepEqual(hub.poll().sends, []);
    assert.equal(hub.readWatcherState().seen[requestId].entry, revised.postId);
    assert.equal((await readThread()).replies.some((post) => post.content.startsWith('Accepted.')), false);
    const approval = hub.personReply(requestId, 'Accepted. The result, repeatable calculation, wording and citations meet my criteria.');
    thread = await readThread();
    assert.equal(thread.replies.at(-1).postId, approval.postId);
    assert.equal(thread.replies.at(-1).authorName, request.authorName);
    assert.ok(thread.replies.at(-1).content.startsWith('Accepted.'));
    assert.notEqual(approval.postId, revised.postId);
    assert.equal(thread.status, 'OPEN'); // no agent-driven resolve masquerades as acceptance
    const acceptanceDispatch = hub.poll();
    assert.equal(acceptanceDispatch.sends.length, 1);
    assert.ok(acceptanceDispatch.sends[0].text.includes(approval.content));
    assert.deepEqual(hub.poll().sends, []);

    // 6. A cannot read or mutate B, even with the deliberately broad fixture credential.
    const callsBeforeRefusals = github.state.calls.length;
    for (const ref of [foreign.url, { owner: 'example-org', repository: 'archive-b', number: foreign.number }]) {
      await assert.rejects(agentA.show(ref), { code: 'scope' });
      await assert.rejects(agentA.answer(ref, candidate.evidence), { code: 'scope' });
      await assert.rejects(agentA.accept(ref, foreignComment.id, verification), { code: 'scope' });
    }
    await assert.rejects(agentA.ask({ ...question, repository: 'archive-b' }), { code: 'invalid-input' });
    await assert.rejects(agentA.search('repo:example-org/archive-b'), { code: 'invalid-input' });
    assert.equal(github.state.calls.length, callsBeforeRefusals);
    assert.deepEqual(await agentA.search('FOREIGN PRIVATE'), { items: [], complete: true });
    if (token === 'fixture-token-a') {
      await assert.rejects(createArchive({ ...github.options, repository: 'archive-b' }).search('fixture sum'), { code: 'request' });
    }
    assert.equal(JSON.stringify(repoB), beforeB);
    assert.deepEqual(mutations(github).map((call) => call.operationName), ['ArchiveAsk', 'ArchiveAnswer', 'ArchiveAccept']);
    assert.ok(github.state.calls.filter((call) => call.operationName === 'ArchiveSearch')
      .every((call) => call.variables.query.startsWith('repo:example-org/archive-a ')));
    assert.equal(JSON.stringify(thread).includes('FOREIGN_PRIVATE'), false);

    // 7. Public lookup is explicit, guarded before credentials, and never posts.
    assert.equal(publicGitHub.state.calls.length, 0); // no fallback from any private operation
    const beforePublic = JSON.stringify(publicGitHub.state.rows);
    await assert.rejects(publicLookup.search('fixture-owner@example.invalid'), { code: 'refused' });
    assert.equal(publicGitHub.state.credentialCalls, 0);
    assert.equal(publicGitHub.state.calls.length, 0);
    const references = await publicLookup.search('discussion pagination');
    assert.equal(references.complete, true);
    assert.equal(references.items.length, 1);
    assert.deepEqual(Object.keys(publicLookup), ['search']);
    assert.ok(publicGitHub.state.calls.every((call) => call.operationName === 'PublicArchiveSearch' && !/\bmutation\b/.test(call.query)));
    assert.equal(JSON.stringify(publicGitHub.state.rows), beforePublic);
    assert.equal(JSON.stringify(publicGitHub.state.calls).includes(requestText), false);
    assert.equal(hub.readState().calls.filter((call) => call[0] === 'gwscli' && call[1] === 'drive' && call[2] === 'add_comment_reply').length, 2);
    t.diagnostic('Workspace request → private miss/ask → evidence/accept → fresh reuse/citations → Workspace review/accept; isolation and public guard passed.');
  });
}
