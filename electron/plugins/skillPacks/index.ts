import { BACKEND_AND_DATA_SKILL_SEEDS } from "./backendAndDataSkills";
import { FRONTEND_AND_DESIGN_SKILL_SEEDS } from "./frontendAndDesignSkills";
import { RELIABILITY_AND_REFACTORING_SKILL_SEEDS } from "./reliabilityAndRefactoringSkills";
import type { BuiltinMarketplaceSeed } from "./types";
import { WORKFLOW_AND_AUTHORING_SKILL_SEEDS } from "./workflowAndAuthoringSkills";

export type { BuiltinMarketplaceSeed } from "./types";
export {
  BACKEND_AND_DATA_SKILL_SEEDS,
  FRONTEND_AND_DESIGN_SKILL_SEEDS,
  RELIABILITY_AND_REFACTORING_SKILL_SEEDS,
  WORKFLOW_AND_AUTHORING_SKILL_SEEDS,
};

export const ENGINEERING_SKILL_PACK_SEEDS: BuiltinMarketplaceSeed[] = [
  ...FRONTEND_AND_DESIGN_SKILL_SEEDS,
  ...BACKEND_AND_DATA_SKILL_SEEDS,
  ...RELIABILITY_AND_REFACTORING_SKILL_SEEDS,
  ...WORKFLOW_AND_AUTHORING_SKILL_SEEDS,
];
