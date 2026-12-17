import assert from "node:assert/strict";
import test from "node:test";
import {
    isPoolCatalog,
    poolIssue,
    poolIds,
} from "../src/modules/pdf2zhPool.ts";

const basic = {
    libraryIds: [7],
    memberCount: 2,
    model: "same",
    allowBatchSplit: true,
};
const catalog = [
    { ...basic, id: "work" },
    { ...basic, id: "home" },
    { ...basic, id: "other", model: "other" },
    { ...basic, id: "fixed", allowBatchSplit: false },
];

test("the picker rejects a stale, malformed or duplicate pool description", () => {
    assert.equal(isPoolCatalog(catalog), true);
    for (const bad of [
        null,
        [],
        [null],
        [basic],
        [...catalog, catalog[0]],
        [{ ...basic, id: "x,y" }],
        [{ ...basic, id: "x", memberCount: 0 }],
    ]) {
        assert.equal(isPoolCatalog(bad), false);
    }
    assert.equal(
        poolIssue(["gone"], true, catalog),
        "operation-error-pool-missing",
    );
});

test("the picker keeps selection order and explains split or model incompatibility", () => {
    assert.deepEqual(poolIds(" home，work "), ["home", "work"]);
    assert.equal(poolIssue(["work", "home"], true, catalog), null);
    assert.equal(
        poolIssue(["work", "fixed"], true, catalog),
        "operation-error-pool-permission",
    );
    assert.equal(
        poolIssue(["work", "other"], true, catalog),
        "operation-error-pool-model",
    );
    assert.equal(
        poolIssue(["work", "home"], false, catalog),
        "operation-error-pool-split",
    );
    assert.equal(poolIssue(["fixed"], false, catalog), null);
});
