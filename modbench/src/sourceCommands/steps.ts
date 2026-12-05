import { join } from 'node:path';
import type { MEditClient, ProgramEnvironment } from '../client';
import type { CommandStep, RunStep, TaskStep } from '../manifestAdapter/manifestAdapter';
import { errorMessage } from '../ports/errorMessage';
import type { ScriptHost } from '../ports/scriptHost';
import type { HostTasks } from '../ports/tasks';
import type { ProgramEnd, ProgramOutput, Programs } from '../programs/programs';

/** The mod a build runs steps for. */
interface StepMod {
  readonly name: string;
  readonly sourceFolder: string;
  readonly folder: string;
}

/** A build file's steps that run outside mEdit: a user task by its label, a Modbench script, and a program (source.md, Build,
 *  stories 13 and 16). */
export interface StepTasks {
  /** The label of each user task this machine has. */
  readonly labels: () => Promise<readonly string[]>;
  /** Runs each step of one build of `mod` in its folder, answering why it did not exit with code 0. The build's command steps
   *  write to one file, which its first empties (story 21). */
  readonly whyStepFailed: (mod: StepMod) => (step: RunStep) => Promise<string | undefined>;
}

const whyEnded = (end: ProgramEnd, program: string): string | undefined => {
  if ('notOnPath' in end) return 'found no program of that name on PATH';
  if ('notStarted' in end) return `did not start: ${end.notStarted}`;
  if ('signal' in end) return `ended on signal ${end.signal}`;
  return end.exitCode === 0 ? undefined : `exited with code ${end.exitCode}`;
};

export function stepTasks<Task, P extends Task, C extends Task, L extends Task, Run>(
  host: HostTasks<Task, P, C, L, Run>, scripts: ScriptHost, programs: Programs, mEdit: Pick<MEditClient, 'programEnvironment'>,
): StepTasks {
  const userTasks = async (): Promise<Task[]> => (await host.fetch()).filter((task) => host.isUserTask(task));
  const runTask = async ({ task, args }: TaskStep, folder: string): Promise<number | string> => {
    const found = (await userTasks()).find((held) => host.labelOf(held) === task);
    if (found === undefined) return `this machine has no user task '${task}'`;
    const withArgs = withStepArgs(host, found, task, args, folder);
    if (typeof withArgs === 'string') return withArgs;
    return await exitCodeOf(host, withArgs.task) ?? `its task '${task}' ended with no exit code`;
  };
  const runScript = async (step: Exclude<RunStep, TaskStep | CommandStep>, { sourceFolder, folder }: StepMod): Promise<number | string> => {
    const interpreter = await scripts.interpreter();
    if (interpreter === undefined) return 'no Python interpreter is selected for this window: select one with Python: Select Interpreter';
    const script = step.kind === 'script' ? join(sourceFolder, step.script) : await scripts.defaultScript(step.name);
    if (script === undefined) return `Modbench ships no default script '${labelOf(step)}'`;
    return await exitCodeOf(host, host.scriptTask(labelOf(step), interpreter, [script, ...step.args], folder)) ?? 'it ended with no exit code';
  };
  const runCommand = async ({ program, args }: CommandStep, { sourceFolder, folder }: StepMod, output: ProgramOutput, variables: ProgramEnvironment): Promise<string | undefined> => {
    const why = whyEnded(await output.run({ program, args: args.map((arg) => arg.replaceAll('${source}', sourceFolder)), folder, variables }), program);
    return why === undefined ? undefined : `step '${program}' ${why}; its output is in '${output.file}'`;
  };
  const run = (step: Exclude<RunStep, CommandStep>, mod: StepMod): Promise<number | string> => (step.kind === 'task' ? runTask(step, mod.folder) : runScript(step, mod));
  return {
    labels: async () => (await userTasks()).map((task) => host.labelOf(task)),
    whyStepFailed: (mod) => {
      let output: Promise<ProgramOutput> | undefined;
      return async (step) => {
        if (step.kind === 'command') {
          // scripts.md, Running a Modbench script, story 2: what the program inherits may name another window's mEdit.
          const variables = mEdit.programEnvironment();
          if (variables === undefined) return `step '${step.program}' did not run: mEdit has no port yet, so the program could not reach it`;
          return (output ??= programs.output(mod.name)).then((held) => runCommand(step, mod, held, variables), (err: unknown) => `step '${step.program}' did not run: ${errorMessage(err)}`);
        }
        const label = labelOf(step);
        const end = await run(step, mod).catch((err: unknown) => `'${label}' could not run: ${errorMessage(err)}`);
        if (end === 0) return undefined;
        return typeof end === 'number' ? `step '${label}' exited with code ${end}` : `step '${label}' did not run: ${end}`;
      };
    },
  };
}

const labelOf = (step: Exclude<RunStep, CommandStep>): string => {
  switch (step.kind) {
    case 'task': return step.task;
    case 'script': return step.script;
    case 'defaultScript': return step.name;
  }
};

// VS Code quotes a process's or a command's arguments; a user task names no quoting for its command line.
function withStepArgs<Task, P extends Task, C extends Task, L extends Task>(
  host: HostTasks<Task, P, C, L, unknown>, task: Task, label: string, args: readonly string[], folder: string,
): { task: Task } | string {
  if (host.isProcessTask(task)) return { task: host.withProcessArgs(task, args, folder) };
  if (!host.isShellTask(task)) return `its task '${label}' is no shell or process task, so it takes no arguments`;
  if (!host.isShellLineTask(task)) return { task: host.withShellArgs(task, args, folder) };
  if (args.length > 0) return `its task '${label}' is one command line, which takes no arguments: give the task an "args" list, which VS Code quotes`;
  return { task: host.withShellLine(task, folder) };
}

// An end can arrive before the host answers which run it started.
function exitCodeOf<Task, Run>(host: Pick<HostTasks<Task, Task, Task, Task, Run>, 'execute' | 'onProcessEnd' | 'onEnd'>, task: Task): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const started: { run?: Run } = {};
    const exitCodes = new Map<Run, number | undefined>();
    const done = new Set<Run>();
    const settle = (): void => {
      if (started.run === undefined || !done.has(started.run)) return;
      stop();
      resolve(exitCodes.get(started.run));
    };
    const listening = [
      host.onProcessEnd((run, exitCode) => { exitCodes.set(run, exitCode); }),
      host.onEnd((run) => { done.add(run); settle(); }),
    ];
    const stop = (): void => { for (const listener of listening) listener.dispose(); };
    host.execute(task).then((run) => { started.run = run; settle(); }, (err: unknown) => {
      stop();
      reject(err instanceof Error ? err : new Error(errorMessage(err)));
    });
  });
}
