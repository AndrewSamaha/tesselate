import assert from "node:assert/strict";
import { parseWorkflowGraph } from "../workflow.ts";

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: "code", role: "Coder", brief: "Do it.", ...extra });
const review = (id: string, subject: string) => ({ id, kind: "review", role: "Reviewer", brief: "Check it.", subject });

// An exempt node needs no reviews.
const exempt = parseWorkflowGraph({ format: 1, nodes: [node("resolver", { reviews: "none" })], output: "resolver" });
assert.equal(exempt.nodes[0].kind === "code" && exempt.nodes[0].reviews, "none");

// A normal code node still needs two reviews.
assert.throws(() => parseWorkflowGraph({ format: 1, nodes: [node("impl")], output: "impl" }), /at least two reviews/);
const reviewed = parseWorkflowGraph({ format: 1, nodes: [node("impl"), review("r1", "impl"), review("r2", "impl")], output: "impl" });
assert.equal(reviewed.nodes.filter(n => n.kind === "review").length, 2);

// An exempt node cannot also carry reviews.
assert.throws(() => parseWorkflowGraph({ format: 1, nodes: [node("resolver", { reviews: "none" }), review("r1", "resolver")] }), /declares no reviews/);

// An unknown value is rejected rather than silently treated as exempt.
assert.throws(() => parseWorkflowGraph({ format: 1, nodes: [node("x", { reviews: "maybe" })] }), /reviews must be/);
console.log("review exemption passed");
