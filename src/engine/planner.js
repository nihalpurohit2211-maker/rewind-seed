import { planIncident, PLAN_SCHEMA, validatePlan } from './plan.js';
import { storePlan } from './approvals.js';

function validatePlanShape(plan) {
  const errors = [];
  for (const field of [
    'plan_id', 'incident_id', 'strategy', 'diagnosis', 'target',
    'preconditions', 'actions', 'risk', 'approval_requirement',
    'postconditions', 'verification', 'on_failure', 'external_effects',
    'action_class', 'basis_seq', 'policy_version', 'plan_hash',
  ]) {
    if (!(field in plan)) {
      errors.push(`missing field: ${field}`);
    }
  }
  return errors;
}

export class Planner {
  async plan(db, incidentId) {
    throw new Error('planner: plan() must be implemented by subclass');
  }
}

export class DeterministicPlanner extends Planner {
  async plan(db, incidentId) {
    const { plan, plan_hash } = planIncident(db, incidentId);
    const errors = validatePlanShape(plan);
    if (errors.length > 0) {
      throw new Error(`planner: invalid plan shape: ${errors.join(', ')}`);
    }
    return { plan, plan_hash };
  }
}

export class ReplayPlanner extends Planner {
  async plan(db, incidentId) {
    const row = db.prepare(
      'SELECT plan_json FROM repair_plans WHERE incident_id = ? AND status = ? ORDER BY created_at DESC LIMIT 1'
    ).get(incidentId, 'approved');
    if (!row) {
      throw new Error(`planner: no approved plan found for incident ${incidentId}`);
    }
    const plan = JSON.parse(row.plan_json);
    const errors = validatePlanShape(plan);
    if (errors.length > 0) {
      throw new Error(`planner: invalid replayed plan shape: ${errors.join(', ')}`);
    }
    return { plan, plan_hash: plan.plan_hash };
  }
}

export class LlmPlanner extends Planner {
  async plan(db, incidentId) {
    if (process.env.PLANNER !== 'llm') {
      throw new Error('planner: LlmPlanner requires PLANNER=llm');
    }
    throw new Error('planner: LlmPlanner not implemented without LLM API');
  }
}

export function createPlanner() {
  const mode = process.env.PLANNER || 'deterministic';
  switch (mode) {
    case 'llm':
      return new LlmPlanner();
    case 'replay':
      return new ReplayPlanner();
    case 'deterministic':
    default:
      return new DeterministicPlanner();
  }
}

export { PLAN_SCHEMA, validatePlanShape };

export default { Planner, DeterministicPlanner, ReplayPlanner, LlmPlanner, createPlanner, PLAN_SCHEMA, validatePlanShape };
