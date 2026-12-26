export type ModelTask = 'classify' | 'generate';
export interface ModelInfo {
  repository: string;
  file: string;
  revision: string;
  bytes: number;
  license: string | null;
  task: ModelTask;
  runtime: string;
}
export interface ModelReview {
  model: ModelInfo;
  reviewId: string | null;
  expiresAt: number;
  choices: Array<{ file: string; bytes: number }>;
  suggestedForCapacity?: boolean;
  capacity: {
    fits: boolean;
    serverBusy?: boolean | null;
    reason: string | null;
    requiredDisk: number;
    requiredMemory: number;
    availableDisk: number | null;
    availableMemory: number | null;
    cores: number | null;
    measuredAt: number | null;
  };
}
export interface ModelJob {
  downloadedBytes?: number | null;
  id: string;
  modelId: string;
  kind: string;
  phase: string;
  errorCode: string | null;
  cancelling: boolean;
  projectId: string | null;
  deploymentId: string | null;
  createdAt: string;
  updatedAt: string;
  attempt: number;
  startedAt: string | null;
}
export interface ModelConnection {
  projectId: string;
  name: string;
  activeDeploymentId: string | null;
  branch: string | null;
  revision: string;
  variables: string[];
}
export interface ManagedModel {
  id: string;
  revision: number;
  desired: ModelInfo;
  active: ModelInfo | null;
  state: string;
  errorCode: string | null;
  bindings: { projectId: string; name: string; stage: string }[];
  job: ModelJob | null;
  updatedAt: string;
  checkedAt: string | null;
  testedAt: string | null;
  example: { sample: number; latency: number; result: number | string } | null;
  metrics: {
    peakMemory: number | null;
    p50: number | null;
    p95: number | null;
    busy: number;
    completed: number;
    failed: number;
  } | null;
}
export type ModelOperation =
  | { kind: 'model-create'; reviewId: string }
  | { kind: 'model-update'; modelId: string; reviewId: string }
  | { kind: 'model-start' | 'model-stop' | 'model-delete'; modelId: string }
  | { kind: 'model-test'; modelId: string; sample: 'first' | 'second' }
  | { kind: 'model-bind' | 'model-unbind'; modelId: string; projectId: string };
export type ModelDecision = {
  action: ModelOperation;
  revision?: number;
  confirmation?: string;
  appRevision?: string;
  deploymentId?: string | null;
};
