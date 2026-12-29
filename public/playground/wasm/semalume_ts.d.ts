/* tslint:disable */
/* eslint-disable */

export class Runtime {
    free(): void;
    [Symbol.dispose](): void;
    cstJson(input: string, entry?: string | null): string;
    editorTokensJson(input: string, encoding: string, entry?: string | null): string;
    explainJson(input: string, offset: number, theme_json?: string | null, vocabulary_json?: string | null, profile_json?: string | null, entry?: string | null): string;
    formatJson(input: string, model_json: string | null | undefined, mode: string, start?: number | null, end?: number | null, offset?: number | null, typed?: string | null, entry?: string | null): string;
    constructor(grammar_json: string, classification_json: string, language?: string | null, embedded_json?: string | null, compiled_plan_json?: string | null);
    precompile(): number;
    presentJson(input: string, theme_json: string, vocabulary_json: string, profile_json?: string | null, entry?: string | null): string;
    renderAnsi(input: string, theme_json: string, vocabulary_json: string, mode: string, entry?: string | null, profile_json?: string | null): string;
    renderDocxXml(input: string, theme_json: string, vocabulary_json: string, profile_json?: string | null, entry?: string | null): string;
    renderDocx(input: string, theme_json: string, vocabulary_json: string, profile_json?: string | null, entry?: string | null): Uint8Array;
    renderHtml(input: string, theme_json: string, entry?: string | null): string;
    renderLatex(input: string, theme_json: string, vocabulary_json: string, profile_json?: string | null, entry?: string | null): string;
    renderPdf(input: string, theme_json: string, vocabulary_json: string, profile_json?: string | null, entry?: string | null): Uint8Array;
    semanticStreamJson(input: string, entry?: string | null): string;
    semanticTokensJson(input: string, encoding: string, entry?: string | null): string;
    tokenizeBatchJson(inputs: string[], entry?: string | null): string[];
    tokenizeJson(input: string, entry?: string | null): string;
}

export function renderCss(theme_json: string, vocabulary_json: string, profile_json?: string | null): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_runtime_free: (a: number, b: number) => void;
    readonly renderCss: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly runtime_cstJson: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly runtime_editorTokensJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly runtime_explainJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number) => void;
    readonly runtime_formatJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => void;
    readonly runtime_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => void;
    readonly runtime_precompile: (a: number) => number;
    readonly runtime_presentJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => void;
    readonly runtime_renderAnsi: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number) => void;
    readonly runtime_renderDocx: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => void;
    readonly runtime_renderDocxXml: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => void;
    readonly runtime_renderHtml: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly runtime_renderLatex: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => void;
    readonly runtime_renderPdf: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => void;
    readonly runtime_semanticStreamJson: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly runtime_semanticTokensJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly runtime_tokenizeBatchJson: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly runtime_tokenizeJson: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly parsanol_c_last_error: () => number;
    readonly parsanol_c_parse: (a: bigint, b: number, c: number, d: number) => number;
    readonly parsanol_c_parse_len: (a: bigint, b: number, c: number, d: number, e: number) => number;
    readonly parsanol_c_register: (a: number) => bigint;
    readonly parsanol_c_release: (a: bigint) => void;
    readonly parsanol_grammar_atom_count: (a: number) => number;
    readonly parsanol_grammar_free: (a: number) => void;
    readonly parsanol_grammar_new: (a: number) => number;
    readonly parsanol_grammar_new_with_error: (a: number, b: number) => number;
    readonly parsanol_grammar_root: (a: number) => number;
    readonly parsanol_mask_free: (a: number) => void;
    readonly parsanol_mask_open: (a: number, b: number, c: number) => number;
    readonly parsanol_mask_step: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly parsanol_parg_apply_bindings: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_artifact_envelope_json: (a: number) => number;
    readonly parsanol_parg_artifact_free: (a: number) => void;
    readonly parsanol_parg_artifact_load: (a: number, b: number) => number;
    readonly parsanol_parg_artifact_parse_and_bind: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_artifact_parse_recovering: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_artifact_parse_with_compatibility: (a: number, b: number, c: number, d: number) => number;
    readonly parsanol_parg_artifact_prepare: (a: number, b: number) => number;
    readonly parsanol_parg_artifact_small_envelope_json: (a: number) => number;
    readonly parsanol_parg_canonical_json: (a: number) => number;
    readonly parsanol_parg_canonical_sha256: (a: number) => number;
    readonly parsanol_parg_error: (a: number, b: number) => number;
    readonly parsanol_parg_error_prepared: (a: number, b: number) => number;
    readonly parsanol_parg_export: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_export_text: (a: number, b: number) => number;
    readonly parsanol_parg_free: (a: number) => void;
    readonly parsanol_parg_generate: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_grammar_free: (a: number) => void;
    readonly parsanol_parg_grammar_prepare: (a: number) => number;
    readonly parsanol_parg_pack: (a: number, b: number) => number;
    readonly parsanol_parg_pack_free: (a: number, b: number) => void;
    readonly parsanol_parg_parse: (a: number, b: number) => number;
    readonly parsanol_parg_parse_and_bind: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_parse_prepared: (a: number, b: number) => number;
    readonly parsanol_parg_parse_recovering: (a: number, b: number, c: number) => number;
    readonly parsanol_parg_parse_with_compatibility: (a: number, b: number, c: number, d: number) => number;
    readonly parsanol_parg_parse_with_reporter: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly parsanol_parg_render_templates: (a: number, b: number) => number;
    readonly parsanol_parse: (a: number, b: number, c: number) => number;
    readonly parsanol_parse_end_pos: (a: number, b: number) => number;
    readonly parsanol_parse_simple: (a: number, b: number) => number;
    readonly parsanol_result_ast_json: (a: number) => number;
    readonly parsanol_result_end_pos: (a: number) => number;
    readonly parsanol_result_error: (a: number) => number;
    readonly parsanol_result_free: (a: number) => void;
    readonly parsanol_result_success: (a: number) => number;
    readonly parsanol_version: () => number;
    readonly parsanol_string_free: (a: number) => void;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_export5: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export6: (a: number) => void;
    readonly __wbindgen_export7: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
