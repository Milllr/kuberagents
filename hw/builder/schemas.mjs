export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    ready: { type: 'boolean' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: { file: { type: 'string' }, line: { type: 'string' }, problem: { type: 'string' }, fix: { type: 'string' } },
        required: ['problem'],
      },
    },
  },
  required: ['ready', 'findings'],
};

export const AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    complete: { type: 'boolean' },
    summary: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          lane: { type: 'string' },
          feature: { type: 'string' },
          priority: { type: 'integer' },
          demo: { type: 'boolean' },
          kind: { type: 'string' },
          depends: { type: 'array', items: { type: 'integer' } },
          paths: { type: 'array', items: { type: 'string' } },
          body: { type: 'string' },
        },
        required: ['title', 'lane', 'body'],
      },
    },
    retry: { type: 'array', items: { type: 'integer' } },
    drop: {
      type: 'array',
      items: { type: 'object', properties: { number: { type: 'integer' }, reason: { type: 'string' } }, required: ['number', 'reason'] },
    },
  },
  required: ['complete', 'summary', 'issues'],
};
