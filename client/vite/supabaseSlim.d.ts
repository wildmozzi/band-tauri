import type { Plugin } from 'vite';
/** vite resolve.alias — 앱 빌드·e2e 빌드·vitest가 같이 쓴다 */
export declare const SUPABASE_SLIM_ALIAS: Record<string, string>;
/** 패키지 안쪽 모듈 바꾸기: importer(그 패키지 안의 파일)가 source로 가져올 때만 */
export declare const SUPABASE_SLIM_MODULES: readonly {
    importer: RegExp;
    source: string;
    stub: string;
}[];
/** 앱 빌드·e2e 빌드·개발 서버(의존성 사전 묶음)에 똑같이 걸린다 — 뺀 기능을 쓰면 개발 중에도 같은 오류가 난다. vitest는 노드용 CJS를 써서 걸리지 않는다 */
export declare function supabaseSlimModules(): Plugin;
