// Only these documents reach the transport. Caller text is always a variable.
const repository = 'id nameWithOwner isPrivate visibility';
const category = 'id name isAnswerable';
const scope = `id number url repository { ${repository} } category { ${category} }`;
const comment = `id url body isAnswer discussion { ${scope} }`;
const discussion = `${scope} title body answer { ${comment} }`;
const page = 'pageInfo { hasNextPage endCursor }';

export const documents = {
  GitHubRepository: `query GitHubRepository($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) { ${repository} }
  }`,
  ArchiveScope: `query ArchiveScope($owner: String!, $name: String!, $first: Int!, $after: String) {
    repository(owner: $owner, name: $name) { ${repository}
      discussionCategories(first: $first, after: $after) { nodes { ${category} } ${page} }
    }
  }`,
  ArchiveSearch: `query ArchiveSearch($query: String!, $first: Int!, $after: String) {
    search(query: $query, type: DISCUSSION, first: $first, after: $after) {
      discussionCount nodes { ... on Discussion { ${discussion} } } ${page}
    }
  }`,
  ArchiveShow: `query ArchiveShow($owner: String!, $name: String!, $number: Int!, $first: Int!, $after: String, $replyAfter: String) {
    repository(owner: $owner, name: $name) { ${repository}
      discussion(number: $number) { ${discussion}
        comments(first: $first, after: $after) { edges { cursor node { ${comment}
          replies(first: $first, after: $replyAfter) { nodes { ${comment} } ${page} }
        } } ${page} }
      }
    }
  }`,
  ArchiveAsk: `mutation ArchiveAsk($input: CreateDiscussionInput!) {
    createDiscussion(input: $input) { discussion { ${discussion} } }
  }`,
  ArchiveAnswer: `mutation ArchiveAnswer($input: AddDiscussionCommentInput!) {
    addDiscussionComment(input: $input) { comment { ${comment} } }
  }`,
  ArchiveAccept: `mutation ArchiveAccept($input: MarkDiscussionCommentAsAnswerInput!) {
    markDiscussionCommentAsAnswer(input: $input) { discussion { ${discussion} } }
  }`,
} as const;
