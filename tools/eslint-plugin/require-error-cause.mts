import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils';

type MessageId =
  'missingCause' | 'swallowed' | 'swallowedRejection' | 'unnamed';

const createRule = ESLintUtils.RuleCreator(
  (name) =>
    `https://github.com/ethanelliott/tessellation/blob/main/tools/eslint-plugin/${name}.mts`,
);

const FUNCTION_TYPES = new Set<AST_NODE_TYPES>([
  AST_NODE_TYPES.ArrowFunctionExpression,
  AST_NODE_TYPES.FunctionDeclaration,
  AST_NODE_TYPES.FunctionExpression,
]);

type Handler = TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression;

function enclosingCatch(node: TSESTree.Node): TSESTree.CatchClause | undefined {
  let current: TSESTree.Node | null | undefined = node.parent;
  while (current != null && !FUNCTION_TYPES.has(current.type)) {
    if (current.type === AST_NODE_TYPES.CatchClause) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

function contains(outer: TSESTree.Node, inner: TSESTree.Node): boolean {
  return outer.range[0] <= inner.range[0] && inner.range[1] <= outer.range[1];
}

function reads(variable: TSESLint.Scope.Variable): TSESLint.Scope.Reference[] {
  return variable.references.filter((reference) => reference.isRead());
}

/** The argument a `.catch()` or `.then()` call passes as its rejection handler. */
function handlerArgument(
  node: TSESTree.CallExpression,
  method: string,
): TSESTree.CallExpressionArgument | undefined {
  if (method === 'catch') {
    return node.arguments.at(0);
  }
  return method === 'then' ? node.arguments.at(1) : undefined;
}

function rejectionHandler(node: TSESTree.CallExpression): Handler | undefined {
  if (
    node.callee.type !== AST_NODE_TYPES.MemberExpression ||
    node.callee.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return undefined;
  }
  const method = node.callee.property.name;
  const handler = handlerArgument(node, method);
  if (
    handler?.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    handler?.type === AST_NODE_TYPES.FunctionExpression
  ) {
    return handler;
  }
  return undefined;
}

/**
 * Errors must be loud or chained: a caught error is named and used, a
 * throw inside a catch carries the caught error (usually as `cause`), and a
 * promise rejection handler looks at the error it receives.
 */
export const requireErrorCause = createRule<[], MessageId>({
  name: 'require-error-cause',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require caught errors to be handled, rethrown or chained as the cause of a new error.',
    },
    schema: [],
    defaultOptions: [],
    messages: {
      unnamed:
        'Name the caught error and handle it: log it, rethrow it, or pass it on as the `cause` of a new error.',
      swallowed:
        'The caught error `{{name}}` is never used. Log it, rethrow it, or pass it on as the `cause` of a new error.',
      missingCause:
        'This throw drops the caught error `{{name}}`. Pass it on, usually as `{ cause: {{name}} }`.',
      swallowedRejection:
        'This rejection handler ignores the error. Log it, rethrow it, or pass it on as the `cause` of a new error.',
    },
  },
  create(context) {
    return {
      CatchClause: (node): void => {
        checkCatch(context, node);
      },
      ThrowStatement: (node): void => {
        checkThrow(context, node);
      },
      CallExpression: (node): void => {
        checkRejection(context, node);
      },
    };
  },
});

type Context = Readonly<TSESLint.RuleContext<MessageId, []>>;

function caught(
  context: Context,
  clause: TSESTree.CatchClause,
): TSESLint.Scope.Variable | undefined {
  return context.sourceCode.getDeclaredVariables(clause).at(0);
}

/** A catch clause must name the error and read it. */
function checkCatch(context: Context, node: TSESTree.CatchClause): void {
  if (node.param === null) {
    context.report({ node, messageId: 'unnamed' });
    return;
  }
  const variable = caught(context, node);
  if (variable !== undefined && reads(variable).length === 0) {
    context.report({
      node: node.param,
      messageId: 'swallowed',
      data: { name: variable.name },
    });
  }
}

/** A throw inside a catch must carry the caught error. */
function checkThrow(context: Context, node: TSESTree.ThrowStatement): void {
  const clause = enclosingCatch(node);
  if (clause?.param == null) {
    return;
  }
  const variable = caught(context, clause);
  if (variable === undefined) {
    return;
  }
  const chained = reads(variable).some((reference) =>
    contains(node.argument, reference.identifier),
  );
  if (!chained) {
    context.report({
      node,
      messageId: 'missingCause',
      data: { name: variable.name },
    });
  }
}

/** A rejection handler must take the error and read it. */
function checkRejection(context: Context, node: TSESTree.CallExpression): void {
  const handler = rejectionHandler(node);
  if (handler === undefined) {
    return;
  }
  const param = handler.params.at(0);
  if (param === undefined) {
    context.report({ node: handler, messageId: 'swallowedRejection' });
    return;
  }
  const variable = context.sourceCode.getDeclaredVariables(handler).at(0);
  if (
    param.type === AST_NODE_TYPES.Identifier &&
    variable !== undefined &&
    reads(variable).length === 0
  ) {
    context.report({ node: handler, messageId: 'swallowedRejection' });
  }
}
