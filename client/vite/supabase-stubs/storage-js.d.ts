/**
 * @supabase/storage-js 빈 구현 (vite/supabaseSlim.ts). createClient가 생성자에서 만들기만 하고 클라이언트는 쓰지 않는다.
 * 만든 뒤 어떤 속성이든 읽으면(supabase.storage.from 등) 바로 오류 — 조용히 아무것도 안 하는 일은 없다.
 */
export declare class StorageClient {
    constructor();
}
