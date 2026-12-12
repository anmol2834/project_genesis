import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { memberActions } from "../member-policy";

const other = (role: "owner" | "admin" | "member") => ({ role, isYou: false });

describe("memberActions mirrors the server policy", () => {
  it("lets everyone leave, and nothing else on themselves", () => {
    for (const actor of ["owner", "admin", "member"] as const) {
      assert.deepEqual(memberActions(actor, { role: actor, isYou: true }), { changeRole: false, transfer: false, remove: false, leave: true });
    }
  });

  it("owners manage everyone except other owners' role", () => {
    assert.deepEqual(memberActions("owner", other("admin")), { changeRole: true, transfer: true, remove: true, leave: false });
    assert.deepEqual(memberActions("owner", other("owner")), { changeRole: false, transfer: false, remove: true, leave: false });
  });

  it("admins only remove members", () => {
    assert.deepEqual(memberActions("admin", other("member")), { changeRole: false, transfer: false, remove: true, leave: false });
    assert.deepEqual(memberActions("admin", other("admin")), { changeRole: false, transfer: false, remove: false, leave: false });
    assert.deepEqual(memberActions("admin", other("owner")), { changeRole: false, transfer: false, remove: false, leave: false });
  });

  it("members manage no one", () => {
    for (const role of ["owner", "admin", "member"] as const) {
      assert.deepEqual(memberActions("member", other(role)), { changeRole: false, transfer: false, remove: false, leave: false });
    }
  });
});
