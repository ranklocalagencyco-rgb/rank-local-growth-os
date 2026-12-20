import { getRuntimeConfig, isWebWorker } from "@/config/env";
import { runJobBatch } from "@/jobs/app-registry";

// One operator invocation, no listening socket, polling, scheduler or HTTP credential.
async function main() {
  if (isWebWorker() || getRuntimeConfig().jobRuntime !== "private-node") throw new Error();
  const result = await runJobBatch({ workerId: "private-" + crypto.randomUUID(), limit: 1 });
  if (!result) throw new Error();
  const { claimed, completed, continued, failed, deadLettered, purgedCandidates } = result;
  console.log(JSON.stringify({ claimed, completed, continued, failed, deadLettered, purgedCandidates }));
  if (failed || deadLettered || result.errors.length) process.exitCode = 1;
}

main().catch(() => {
  console.error("Private batch unavailable. Check the isolated target and runtime configuration.");
  process.exitCode = 2;
});
