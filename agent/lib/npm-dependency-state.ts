import { defineState } from "eve/context";
import type { NpmCommitInstallPlan } from "../../src/sandbox/npm-install-plan-service.js";

export interface NpmDependencyBundleRecord {
  repository: string;
  commitSha: string;
  planId: string;
  bundleId: string;
  packageCount: number;
  compressedBytes: number;
  expandedBytes: number;
  npmCliVersion: string;
  npmCliSha256: string;
}

const MAX_STORED_NPM_PLANS = 50;
const MAX_STORED_NPM_BUNDLES = 50;

const npmPlans = defineState<Record<string, NpmCommitInstallPlan>>(
  "engineering-director.npm-install-plans",
  () => ({}),
);

const npmBundles = defineState<Record<string, NpmDependencyBundleRecord>>(
  "engineering-director.npm-dependency-bundles",
  () => ({}),
);

function planKey(repository: string, commitSha: string, planId: string): string {
  return JSON.stringify([repository, commitSha.toLowerCase(), planId.toLowerCase()]);
}

function sourcePrefix(repository: string, commitSha: string): string {
  return JSON.stringify([repository, commitSha.toLowerCase()]).slice(0, -1) + ",";
}

export function storeNpmInstallPlan(plan: NpmCommitInstallPlan): void {
  if (plan.status !== "ready" || !plan.planId || !plan.requiresUserApproval) {
    return;
  }
  const key = planKey(plan.repository, plan.commitSha, plan.planId);
  npmPlans.update((current) => {
    const next = { ...current };
    const prefix = sourcePrefix(plan.repository, plan.commitSha);
    for (const existingKey of Object.keys(next)) {
      if (existingKey.startsWith(prefix)) delete next[existingKey];
    }
    while (Object.keys(next).length >= MAX_STORED_NPM_PLANS) {
      const oldestKey = Object.keys(next)[0];
      if (!oldestKey) break;
      delete next[oldestKey];
    }
    return { ...next, [key]: plan };
  });
}

export function getNpmInstallPlan(
  repository: string,
  commitSha: string,
  planId: string,
): NpmCommitInstallPlan | undefined {
  return npmPlans.get()[planKey(repository, commitSha, planId)];
}

export function storeNpmDependencyBundle(
  record: NpmDependencyBundleRecord,
): void {
  const key = planKey(record.repository, record.commitSha, record.planId);
  npmBundles.update((current) => {
    const next = { ...current };
    const prefix = sourcePrefix(record.repository, record.commitSha);
    for (const existingKey of Object.keys(next)) {
      if (existingKey.startsWith(prefix)) delete next[existingKey];
    }
    while (Object.keys(next).length >= MAX_STORED_NPM_BUNDLES) {
      const oldestKey = Object.keys(next)[0];
      if (!oldestKey) break;
      delete next[oldestKey];
    }
    return { ...next, [key]: record };
  });
}

export function getNpmDependencyBundle(
  repository: string,
  commitSha: string,
  planId: string,
): NpmDependencyBundleRecord | undefined {
  return npmBundles.get()[planKey(repository, commitSha, planId)];
}
