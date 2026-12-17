import type { AccountPoolSelection } from "./pdf2zhTypes";

export interface PoolDescription {
    id: string;
    model: string;
    memberCount: number;
    libraryIds: number[];
    allowBatchSplit: boolean;
}

const validId = (id: unknown): id is string =>
    typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id);

export function poolIds(value: string) {
    return value.trim() ? value.split(/[,，]/).map((s) => s.trim()) : [];
}

export function poolIssue(
    ids: string[],
    split: boolean,
    catalog?: PoolDescription[],
    libraryId?: number,
) {
    if (!ids.every(validId) || new Set(ids).size !== ids.length)
        return "operation-error-pool-ids";
    if (ids.length > 1 && !split) return "operation-error-pool-split";
    if (catalog) {
        const chosen = ids.map((id) => catalog.find((p) => p.id === id));
        if (chosen.some((p) => !p)) return "operation-error-pool-missing";
        if (split && chosen.some((p) => !p?.allowBatchSplit))
            return "operation-error-pool-permission";
        if (new Set(chosen.map((p) => p?.model)).size > 1)
            return "operation-error-pool-model";
        if (
            libraryId !== undefined &&
            chosen.some((p) => !p?.libraryIds.includes(libraryId))
        )
            return "operation-error-pool-library";
    }
    return null;
}

export function poolSelection(
    ids: string[],
    splitBatches: boolean,
): AccountPoolSelection {
    return ids.length === 1
        ? { id: ids[0], splitBatches }
        : { ids, splitBatches };
}

export function isPoolCatalog(value: unknown): value is PoolDescription[] {
    return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every(
            (p) =>
                validId(p?.id) &&
                typeof p.model === "string" &&
                p.model.trim() &&
                Array.isArray(p.libraryIds) &&
                p.libraryIds.length > 0 &&
                p.libraryIds.every(
                    (id: number) => Number.isSafeInteger(id) && id > 0,
                ) &&
                Number.isSafeInteger(p.memberCount) &&
                p.memberCount > 0 &&
                typeof p.allowBatchSplit === "boolean",
        ) &&
        new Set(value.map((p) => p.id)).size === value.length
    );
}
