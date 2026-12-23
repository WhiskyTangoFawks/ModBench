export const FOLDER_REMOVAL_MESSAGE =
    'A test removes a folder through removeAll in src/test/support/removeAll.ts: on Windows its failure names the processes that could hold the folder.';

export const FOLDER_REMOVAL_SELECTOR =
    "CallExpression[callee.name=/^rm(Sync)?$/]:has(Property[key.name='recursive']):not(:has(Property[key.name='maxRetries']))";
