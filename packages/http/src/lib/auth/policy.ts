import { forbidden, notFound } from '../errors.js';
import { type Principal, principal } from './strategy.js';

/**
 * Says whether someone may do something: `who` is undefined for a request
 * without credentials, and `subject` what they would do it to.
 */
export type PolicyRule<Subject extends readonly unknown[]> = (
  who: Principal | undefined,
  ...subject: Subject
) => boolean | Promise<boolean>;

type PolicyRules = Readonly<Record<string, PolicyRule<never>>>;

type SubjectOf<Rule> = Rule extends (
  who: Principal | undefined,
  ...subject: infer Subject
) => unknown
  ? Subject
  : never;

type ActionOn<Rules, Subject extends readonly unknown[]> = {
  [Action in keyof Rules]: Subject extends readonly [
    ...SubjectOf<Rules[Action]>,
    ...unknown[],
  ]
    ? Action
    : never;
}[keyof Rules] &
  string;

/** Options of `definePolicy()`. */
export interface PolicyOptions<Rules> {
  /**
   * The action it takes to know that something exists. Whoever may not do it
   * gets a 404 in place of a 403 for every action.
   */
  visible?: keyof Rules & string;
}

/** Who may do what, made by `definePolicy()`. */
export class Policy<Rules extends PolicyRules> {
  constructor(
    /** The rules as given, to test without a request. */
    readonly rules: Rules,
    private readonly options: PolicyOptions<Rules>,
  ) {}

  /** Whether the current principal may do `action`. */
  async allows<Action extends keyof Rules & string>(
    action: Action,
    ...subject: SubjectOf<Rules[Action]>
  ): Promise<boolean> {
    return this.ask(action, subject);
  }

  /**
   * Passes if the current principal may do `action`. Otherwise throws 401 for
   * a request without credentials, and 403, or 404 where `visible` says so,
   * for one with them.
   */
  async check<Action extends keyof Rules & string>(
    action: Action,
    ...subject: SubjectOf<Rules[Action]>
  ): Promise<void> {
    if (await this.ask(action, subject)) {
      return;
    }
    principal();
    const { visible } = this.options;
    if (
      visible !== undefined &&
      (visible === action || !(await this.ask(visible, subject)))
    ) {
      throw notFound();
    }
    throw forbidden(`You are not allowed to do this: ${action}.`, {
      code: 'not_allowed',
    });
  }

  /**
   * Every action on `subject`, and whether the current principal may do it:
   * for a page to know which buttons to show.
   *
   * ```ts
   * handler: async () => ({ ...project, can: await projects.actions(project) })
   * ```
   */
  async actions<Subject extends readonly unknown[]>(
    ...subject: Subject
  ): Promise<Record<ActionOn<Rules, Subject>, boolean>> {
    const allowed: Record<string, boolean> = {};
    for (const [action, rule] of Object.entries(this.rules)) {
      if (rule.length <= subject.length + 1) {
        allowed[action] = await this.ask(action, subject);
      }
    }

    return allowed;
  }

  private async ask(
    action: string,
    subject: readonly unknown[],
  ): Promise<boolean> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the public methods take the subject of this action's rule.
    const rule = this.rules[action] as PolicyRule<readonly unknown[]>;
    return rule(principal({ optional: true }), ...subject);
  }
}

/**
 * Keeps the rules for who may do what to one kind of thing in one place.
 * Rules run in the injection context.
 *
 * ```ts
 * export const projectPolicy = definePolicy(
 *   {
 *     create: (who) => who !== undefined,
 *     read: (who, project: Project) => project.public || project.ownerId === who?.id,
 *     delete: (who, project: Project) => project.ownerId === who?.id,
 *   },
 *   { visible: 'read' },
 * );
 *
 * await projectPolicy.check('delete', project);
 * ```
 */
export function definePolicy<const Rules extends PolicyRules>(
  rules: Rules,
  options: PolicyOptions<Rules> = {},
): Policy<Rules> {
  return new Policy(rules, options);
}
