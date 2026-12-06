/** The environment a program inherits. */
export type InheritedEnvironment = Readonly<Record<string, string | undefined>>;
/** The variables a program gets over the environment it inherits. */
export type ProgramEnvironment = (inherited: InheritedEnvironment) => Record<string, string>;
