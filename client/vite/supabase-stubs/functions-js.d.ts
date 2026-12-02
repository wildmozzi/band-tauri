/**
 * @supabase/functions-js 빈 구현 (vite/supabaseSlim.ts). supabase.functions는 읽을 때 FunctionsClient를 만드는 getter라
 * 쓰면 바로 오류다. supabase-js가 다시 내보내는 오류 클래스·지역 값은 형태만 맞춘다(앱은 쓰지 않는다).
 */
export declare class FunctionsClient {
    constructor();
}
export declare class FunctionsError extends Error {
    context: unknown;
    constructor(message: string, name?: string, context?: unknown);
}
export declare class FunctionsFetchError extends FunctionsError {
}
export declare class FunctionsHttpError extends FunctionsError {
}
export declare class FunctionsRelayError extends FunctionsError {
}
export declare const FunctionRegion: {};
