export const productResourceLabel = (type: string) => type === "Stack" ? "Deployment" : type;
export const publicExecution = (type: string) => !["Deploy", "BatchDeploy"].includes(type) && !/(Swarm|ResourceSync|Sync|Repo|Build|Deployment)/.test(type);
export const executionLabel = (type: string) => type.replace(/Stack/g, "Deployment");

// None is an inert editor placeholder; it is not offered as an operation.
export const procedureExecutionAllowed = (type: string, admin: boolean) =>
  type === "None" || admin || ["RunAction", "BatchRunAction", "SendAlert"].includes(type);
