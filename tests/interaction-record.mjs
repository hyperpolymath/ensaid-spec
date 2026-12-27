// SPDX-License-Identifier: MPL-2.0
// Offline conformance fixtures for Section 10. Never dereference a locator.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import Ajv2020 from "ajv/dist/2020.js";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const doc = read("docs/examples/affinescript-interaction-record.adoc");
const records = doc
  .replaceAll("\r\n", "\n")
  .split("\n[source,json]\n----\n")
  .slice(1)
  .map((block) => {
    const end = block.indexOf("\n----\n");
    assert.ok(end >= 0, "Unclosed JSON block");
    return JSON.parse(block.slice(0, end));
  });
assert.equal(records.length, 2, "Expected one record per profile");
const [draft, original] = records;
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
function compile(version) {
  const schema = JSON.parse(read("spec/schemas/interaction-record-" + version + ".schema.json"));
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  return ajv.compile(schema);
}
const legacy = compile("0.1");
const current = compile("1.0-draft.1");

// This is the second, local pass. Schema validation is a prerequisite.
const kinds = {
  exact: ["binding-proof", "binding-policy"],
  conservative: ["loss-declaration"],
  heuristic: ["generator-provenance"],
  refused: ["refusal-reason"],
};
function referenceError(record) {
  const ids = new Set(record.participants.map((p) => p.id));
  if (ids.size !== record.participants.length) return "duplicate-id";
  if (!ids.has(record.intent.originator)) return "originator";
  if (record.interpretations.some((i) => !ids.has(i.participant))) return "speaker";
  if (record.record_id === record.continuation.predecessor) return "self-link";
  const t = record.translation;
  if (!t) return null;
  const entry = record.evidence.find((_, i) => t.evidence === "#/evidence/" + i);
  if (!entry) return "unresolved";
  if (!kinds[t.fidelity].includes(entry.kind)) return "kind";
  if (entry.verification === "rejected") return "rejected";
  return null;
}

const totals = { positive: 0, structural: 0, references: 0 };
function positive(name, r, check = current) {
  assert.ok(check(r), name + " " + ajv.errorsText(check.errors));
  if (check === current) assert.equal(referenceError(r), null, name);
  totals.positive++;
}
function invalid(r, path, keyword, check = current) {
  const label = path + " expected " + keyword;
  assert.equal(check(r), false, label);
  assert.ok(
    check.errors.some((e) => e.instancePath === path && e.keyword === keyword),
    label + " " + ajv.errorsText(check.errors),
  );
  if (check === current || check === legacy) totals.structural++;
}
function broken(r, reason) {
  assert.ok(current(r), reason + " " + ajv.errorsText(current.errors));
  assert.equal(referenceError(r), reason);
  totals.references++;
}
function change(edit, source = draft) {
  const record = structuredClone(source);
  edit(record);
  return record;
}

assert.equal(original.schema, "ensaid-interaction/0.1-proposal");
assert.equal(draft.schema, "ensaid-interaction/1.0-draft.1");
const { record_id: snapshotId, ...shared } = draft;
assert.ok(snapshotId);
assert.deepEqual({ ...shared, schema: original.schema }, original);
positive("archived AffineScript", original, legacy);
positive("draft AffineScript", draft);
invalid(original, "/schema", "const");
invalid(draft, "/schema", "const", legacy);
for (const [fixture, check] of [[original, legacy], [draft, current]]) {
  for (const field of ["schema", "authority", "obligations"]) {
    invalid(change((r) => delete r[field], fixture), "", "required", check);
  }
  for (const field of ["source", "scope", "decision"]) {
    invalid(change((r) => delete r.authority[field], fixture), "/authority", "required", check);
  }
  for (const field of ["generator", "validation_target", "evidence"]) {
    invalid(change((r) => delete r.translation[field], fixture), "/translation", "required", check);
  }
  invalid(change((r) => delete r.evidence[0].producer, fixture), "/evidence/0", "required", check);
  invalid(change((r) => delete r.interpretations[0].participant, fixture), "/interpretations/0", "required", check);
  invalid(change((r) => r.obligations[0].status = "passed", fixture), "/obligations/0/status", "enum", check);
  assert.equal(fixture.authority.decision, "pending");
  assert.equal(fixture.execution.status, "not-started");
  assert.equal(fixture.execution.receipt, null);
  assert.equal(fixture.translation.fidelity, "heuristic");
  assert.equal(fixture.translation.evidence, "#/evidence/0");
  assert.deepEqual(fixture.obligations.map((o) => o.status), ["unknown", "unknown"]);
  assert.deepEqual(fixture.interpretations.map((i) => i.participant), ["operator", "agent-1"]);
}

positive("disagreement", change((r) => r.interpretations[1].status = "disputed"));
positive("immutable request reference", change((r) => {
  delete r.intent.request;
  r.intent.request_ref = "example:request/revision/7";
}));
invalid(change((r) => delete r.intent.request), "/intent", "oneOf");
invalid(change((r) => r.intent.request_ref = "example:other"), "/intent", "oneOf");
invalid(change((r) => r.authority.source = "  "), "/authority/source", "pattern");
invalid(change((r) => r.execution.provider = ""), "/execution/provider", "pattern");
invalid(change((r) => r.authority.unrecognised = true), "/authority", "additionalProperties");
invalid(change((r) => delete r.record_id), "", "required");
invalid(change((r) => delete r.continuation.predecessor), "/continuation", "required");
broken(change((r) => r.participants[1].id = r.participants[0].id), "duplicate-id");
broken(change((r) => r.intent.originator = "missing"), "originator");
broken(change((r) => r.interpretations[1].participant = "missing"), "speaker");
broken(change((r) => r.continuation.predecessor = r.record_id), "self-link");

const next = change((r) => {
  r.continuation.predecessor = r.record_id;
  r.record_id = "example-affinescript-001-r2";
  r.interpretations[1].status = "superseded";
  r.interpretations.push({participant: "operator", status: "asserted", claim: "Documentation only."});
});
positive("continuation", next);
assert.equal(next.continuation.predecessor, draft.record_id);
assert.equal(next.interaction_id, draft.interaction_id);
assert.equal(draft.interpretations[1].status, "proposed");
positive("no translation, no evidence or obligations", change((r) => {
  delete r.translation;
  r.evidence = [];
  r.obligations = [];
}));
positive("PCC-shaped obligation references", change((r) => {
  r.obligations = [
    {ref: "contract:demo", status: "satisfied"},
    {ref: "model:demo", status: "unsatisfied"},
    {ref: "wired:demo", status: "blocked"},
  ];
  r.evidence.push({producer: "fixture", kind: "pcc-report", locator: "example:pcc/demo", verification: "reported"});
}));

// Exercise every cell in the S10-4 matrix, including reports of denied work.
const pairs = {
  "not-started": ["not-started"],
  proposed: ["not-started"],
  dispatched: ["queued", "accepted", "unknown"],
  completed: ["completed"],
  failed: ["failed"],
  cancelled: ["cancelled", "not-started"],
};
const statuses = ["not-started", "queued", "accepted", "completed", "failed", "cancelled", "unknown"];
for (const [action, allowed] of Object.entries(pairs)) {
  for (const status of statuses) {
    const r = change((x) => {
      x.authority.decision = "denied";
      x.action.status = action;
      x.execution = {provider: "fixture", status, receipt: null};
    });
    if (allowed.includes(status)) positive(action + "/" + status, r);
    else invalid(r, "/execution/status", "enum");
  }
}
const done = change((r) => {
  r.authority.decision = "authorised";
  r.action = {capability: "compile", status: "completed", side_effects: []};
  r.execution = {provider: "fixture", status: "completed", receipt: "example:receipt/1"};
});
positive("completion without semantic verification", done);
assert.equal(done.translation.fidelity, "heuristic");
assert.equal(done.evidence[0].verification, "unverified");
invalid(change((r) => delete r.execution.receipt, done), "/execution", "required");
invalid(change((r) => r.execution.receipt = " "), "/execution/receipt", "pattern");
invalid(change((r) => r.execution.receipt = "example:early"), "/execution/receipt", "type");
invalid(change((r) => r.execution.status = "delivered"), "/execution/status", "enum");

function translation(fidelity, kind, details) {
  return change((r) => {
    r.translation = {fidelity, evidence: "#/evidence/1", ...details};
    r.evidence.push({producer: "fixture", kind, locator: "example:" + kind, verification: "reported"});
  });
}
const binding = {theory_pack: "example:theory", backend: "example:backend"};
const exact = translation("exact", "binding-proof", binding);
const conservative = translation("conservative", "loss-declaration", {...binding, losses: ["layout"]});
const refused = translation("refused", "refusal-reason", {reason_code: "unsupported"});
positive("exact proof reference", exact);
positive("exact policy reference", translation("exact", "binding-policy", binding));
positive("declared loss", conservative);
positive("refusal", refused);
for (const r of [exact, conservative]) {
  for (const field of ["theory_pack", "backend"]) {
    invalid(change((x) => delete x.translation[field], r), "/translation", "required");
  }
}
invalid(change((r) => r.translation.losses = [], conservative), "/translation/losses", "minItems");
invalid(change((r) => delete r.translation.reason_code, refused), "/translation", "required");
invalid(change((r) => r.translation.fidelity = "exact"), "/translation", "required");
invalid(change((r) => r.translation.generator = "surplus", exact), "/translation", "unevaluatedProperties");
for (const pointer of ["#/evidence/00", "#/evidence/-1", "#/participants/0", "https://example.invalid/"]) {
  invalid(change((r) => r.translation.evidence = pointer), "/translation/evidence", "pattern");
}
broken(change((r) => r.translation.evidence = "#/evidence/2"), "unresolved");
broken(change((r) => r.translation.evidence = "#/evidence/0", exact), "kind");
broken(change((r) => r.evidence[1].verification = "rejected", exact), "rejected");
console.log("Section 10 passed", totals);

// Supply a local, pinned registry checkout to exercise the foreign schema.
// This checks the envelope and FYI shape only. No dispatch, format or Nickel checks.
if (process.argv.length > 3) throw Error("Expected only --boj");
if (process.argv[2]) {
  const { default: Ajv7 } = await import("ajv/dist/ajv.js");
  assert.equal(process.argv[2], "--boj");
  const source = readFileSync(0, "utf8").replaceAll("\r\n", "\n");
  // Compile only the inspected registry revision. Recheck both shapes on update.
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    "34c667358f95d905ebdd7e51d467f4a4c80183068a0d1deef5b641097829af91",
    "Unexpected BoJ schema revision",
  );
  const coord = JSON.parse(source);
  assert.equal(coord.$id, "https://boj.dev/schemas/coord-messages/v1.json");
  assert.equal(coord.$schema, "https://json-schema.org/draft-07/schema#");
  assert.ok(coord.envelope && coord.payloads.fyi);
  const validator = new Ajv7({ strict: true, validateFormats: false });
  const envelope = validator.compile(coord.envelope);
  const payload = validator.compile(coord.payloads.fyi);
  const message = {
    version: 1,
    msg_id: "123456789abc",
    prev_msg_hash: "0".repeat(64),
    sender: "test-abcd",
    recipient: "test-1234",
    timestamp: "2026-12-27T00:00:00Z",
    op_kind: "fyi",
    risk_tier: 1,
    payload: { message: "See interaction record" },
    correlation_id: draft.interaction_id,
  };
  assert.ok(envelope(message) && payload(message.payload));
  assert.ok(new TextEncoder().encode(JSON.stringify(message)).length <= 512);
  assert.ok(new TextEncoder().encode(JSON.stringify(draft)).length > 512);
  invalid({ ...message, interaction_record: draft }, "", "additionalProperties", envelope);
  invalid({ ...message, correlation_id: "x".repeat(65) }, "/correlation_id", "maxLength", envelope);
  invalid({ ...message.payload, interaction_id: "demo" }, "", "additionalProperties", payload);
  invalid(draft, "", "required", envelope);
  console.log("BoJ envelope and FYI shape passed (1 accepted, 4 rejected)");
}
