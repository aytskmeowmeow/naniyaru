const RULE_ID = 'local/require-disable-description';
const BLOCK_DISABLE_DIRECTIVE_RE = /^eslint-disable(?:-(?:next-)?line)?(?=$|\s)/;
const LINE_DISABLE_DIRECTIVE_RE = /^eslint-disable-(?:next-)?line(?=$|\s)/;
const DESCRIPTION_RE = /^[\s\S]*?\s(-{2,})\s+([\s\S]+)$/;

const MISSING_DESCRIPTION_MESSAGE =
  'eslint-disable 系コメントに理由（-- <理由>）がありません。' +
  '正当性の検証できないルール無効化を防ぐため、コメント末尾に「-- <理由>」形式で無効化の理由を必ず記述してください' +
  '（例: // eslint-disable-next-line <rule-name> -- <理由>）。' +
  '(規約: ai-friendly-lint-rules)';

function hasDisableDescription(comment) {
  const trimmed = comment.value.trim();
  const directiveRe =
    comment.type === 'Line' ? LINE_DISABLE_DIRECTIVE_RE : BLOCK_DISABLE_DIRECTIVE_RE;
  const directiveMatch = directiveRe.exec(trimmed);
  if (!directiveMatch) return true;

  const rest = trimmed.slice(directiveMatch[0].length);
  const descMatch = DESCRIPTION_RE.exec(rest);
  if (!descMatch || descMatch[1] !== '--') return false;

  const cleaned = descMatch[2].replace(/[\s*-]/g, '');
  return cleaned.length > 0;
}

export const localPlugin = {
  meta: {
    name: 'eslint-plugin-local',
  },
  processors: {
    'preserve-disable-description': {
      meta: { name: 'preserve-disable-description' },
      supportsAutofix: true,
      preprocess(text) {
        return [text];
      },
      postprocess(messages) {
        const base = messages[0] ?? [];
        return base.map((m) => {
          if (m.ruleId === RULE_ID && m.suppressions) {
            const restored = { ...m };
            delete restored.suppressions;
            return restored;
          }
          return m;
        });
      },
    },
  },
  rules: {
    'require-disable-description': {
      meta: {
        type: 'problem',
        docs: {
          description: 'eslint-disable 系コメントに「-- <理由>」の記述を必須にする',
        },
        schema: [],
        messages: {
          missingDescription: MISSING_DESCRIPTION_MESSAGE,
        },
      },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (!hasDisableDescription(comment)) {
                context.report({
                  loc: comment.loc,
                  messageId: 'missingDescription',
                });
              }
            }
          },
        };
      },
    },
  },
};
