import assert from "node:assert/strict";
import { selectReadinessReviews } from "../tesselate.ts";

const candidate={repository_id:"repository",commit_id:"a".repeat(40)};
const task={id:"task",status:"completed",owner:"coder",submitted_commits:[candidate]};
const rounds=[{id:"old",round:1,commit_refs:[{...candidate,commit_id:"b".repeat(40)}]},
  {id:"current",round:2,commit_refs:[candidate]}];
const reviews=["one","two"].map(reviewer=>({id:`review-${reviewer}`,round_id:"current",reviewer,
  passed:true,summary:"Independently reviewed",findings:[],unverified:[]}));
const select=(t=task,rs=rounds,vs=reviews,n=2)=>selectReadinessReviews(t,rs,vs,n);
const current=select();
assert.equal(current.length,2);
assert.deepEqual(current.map(r=>r.id),["review-one","review-two"]);
assert.ok(current.every(r=>r.task_id===task.id && r.round_id==="current" && r.task_author==="coder"));
assert.ok(current.every(r=>r.candidate?.commit_id===candidate.commit_id && r.required_reviewers===2));
for(const verdicts of [
  [],reviews.slice(0,1),
  reviews.map(r=>({...r,round_id:"old"})),
  reviews.map(r=>({...r,reviewer:"one"})),
  [reviews[0],{...reviews[1],reviewer:"coder"}],
  [reviews[0],{...reviews[1],passed:false}],
  [reviews[0],{...reviews[1],unverified:["required check not performed"]}],
  [reviews[0],{...reviews[1],id:""}],
]) assert.throws(()=>select(task,rounds,verdicts),/Readiness evidence missing/);
assert.throws(()=>select({...task,status:"in_review"}),/completed, candidate-bound/);
assert.throws(()=>select({...task,owner:""}),/completed, candidate-bound/);
assert.throws(()=>select(task,[{...rounds[1],commit_refs:[{...candidate,repository_id:"other"}]}]),/candidate-bound/);
assert.throws(()=>select(task,[...rounds,{id:"newest",round:3,commit_refs:[{...candidate,commit_id:"c".repeat(40)}]}]),/candidate-bound/);
assert.throws(()=>select(task,rounds,reviews,3),/3 distinct/);
assert.equal(select(task,rounds,[...reviews,{...reviews[0],id:"review-three",reviewer:"three"}],3).length,3);
console.log("PASS readiness review selection: recorded verdicts, exact candidates, current rounds, independent reviewers and required checks");
