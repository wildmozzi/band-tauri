/**
 * 개발 실행 전용 서버 프록시(P1-12b)의 경로 규칙. 브라우저(apiUrl.ts)와 Vite 개발 서버 플러그인(vite/bandServerProxy)이 함께 쓴다.
 *
 * 개발 모드에서 VITE_API_URL/VITE_SIGNALING_URL이 'auto'(또는 비어 있음)면 앱은 서버에 직접 붙지 않고
 * 자기 Vite 개발 서버(https://localhost:5173)의 `/__band_server/<http|https>/<host>:<port>/...`로 붙는다.
 * Vite가 그 요청을 대상 서버로 넘긴다. 페이지와 같은 출처라 https 화면에서 평문 ws 서버(mixed content)·CSP 제한 없이 붙는다.
 *
 * 대상은 localhost·루프백·사설 IPv4(10/8, 172.16/12, 192.168/16)만 허용한다. 도메인 이름은 받지 않는다(DNS 재바인딩 방지).
 * 이 파일은 DOM·Node API를 쓰지 않는다(양쪽에서 import).
 */
export declare const DEV_SERVER_PROXY_PREFIX = "/__band_server";
export declare const DEFAULT_DEV_SERVER_PORT = 8080;
export type DevServerScheme = 'http' | 'https';
export interface DevServerTarget {
    scheme: DevServerScheme;
    /** 'localhost' 또는 점 표기 IPv4 */
    host: string;
    port: number;
}
/**
 * 엄격한 IPv4 파서: 정규 점-10진 4옥텟만(각 0~255, 앞자리 0 거부).
 * `010.8.8.8`처럼 앞자리 0이 붙은 표기는 glibc·macOS의 inet_aton이 8진수로 읽어(→ 8.8.8.8) 검사한 주소와
 * 실제 연결 주소가 달라지므로 받지 않는다(PR #56 M2). 16진(0x7f)·정수(2130706433)·축약 표기도 거부.
 */
export declare function parseIpv4(host: string): number[] | null;
/** localhost, 127/8, 10/8, 172.16/12, 192.168/16만 true */
export declare function isLocalOrPrivateHost(host: string): boolean;
/** 대상이 이 PC 자신(localhost·127/8)인가 */
export declare function isLoopbackTarget(host: string): boolean;
/** 소켓 원격 주소(Node `socket.remoteAddress`)가 루프백인가: 127/8, ::1, ::ffff:127.x */
export declare function isLoopbackRemoteAddress(addr: string | undefined): boolean;
/**
 * 설정 화면 입력값 → 대상. "192.168.0.10", "192.168.0.10:8080", "http://192.168.0.10:8080", "https://localhost:8443".
 * 스킴이 없으면 defaultScheme, 포트가 없으면 8080. 경로·쿼리가 붙거나 허용 범위 밖 주소면 null.
 */
export declare function parseDevServerInput(input: string, defaultScheme: DevServerScheme): DevServerTarget | null;
/** 대상 → 프록시 경로 접두사(끝 슬래시 없음) */
export declare function devServerProxyPath(t: DevServerTarget): string;
/** 표시용 "http://192.168.0.10:8080" */
export declare function formatDevServerTarget(t: DevServerTarget): string;
export type ProxyPathMatch = 
/** 프록시 경로가 아님(다른 핸들러로 넘김) */
{
    kind: 'none';
}
/** 프록시 경로지만 대상이 허용 범위 밖이거나 형식이 틀림(거부) */
 | {
    kind: 'invalid';
} | {
    kind: 'ok';
    target: DevServerTarget;
    path: string;
};
/**
 * 요청 URL(경로+쿼리) → 대상과 대상에 보낼 경로. Vite 플러그인이 HTTP·WebSocket 업그레이드 둘 다에 쓴다.
 * `/__band_server/http/192.168.0.10:8080/api/rooms?x=1` → http, 192.168.0.10, 8080, `/api/rooms?x=1`
 */
export declare function matchDevServerProxyPath(url: string): ProxyPathMatch;
/**
 * 프록시가 넘겨 주는 대상 경로를 밴드 서버(server/src/app.ts·wsService)의 표면으로 고정한다(PR #56 H1).
 * - HTTP: `/api/...`, `/uploads/...`, `/health`
 * - WebSocket 업그레이드: 시그널링(`/` + 쿼리)만
 * `.`·`..` 경로 조각(퍼센트 인코딩 포함)과 역슬래시는 거부한다(업스트림이 정규화하면 다른 경로가 됨).
 */
export declare function isAllowedProxyPath(path: string, upgrade: boolean): boolean;
export interface ProxyRequestInfo {
    /** 요청 소켓의 원격 주소 */
    remoteAddress: string | undefined;
    /** Origin 헤더(없으면 undefined) */
    origin: string | undefined;
    /** Sec-Fetch-Site 헤더(없으면 undefined) */
    secFetchSite: string | undefined;
    /** 업그레이드 요청이면 Upgrade 헤더 값, 일반 HTTP면 null */
    upgrade: string | null;
}
export interface ProxyPolicy {
    /** 허용 출처(개발 페이지 자신의 출처). 소문자 정확 일치 */
    allowedOrigins: ReadonlySet<string>;
    /** 허용 대상 포트(밴드 서버 포트) */
    allowedPorts: ReadonlySet<number>;
}
/**
 * 프록시 요청 허용 여부. 거부면 사유 문자열, 허용이면 null. Vite 플러그인이 HTTP·업그레이드 모두에 쓴다.
 * - H1: 업그레이드는 `websocket`만. 대상 포트·경로는 밴드 서버로 고정. 요청자가 루프백이 아니면(LAN 기기)
 *   대상이 루프백인 요청 거부 → LAN 기기가 개발 PC의 127.0.0.1 전용 포트에 닿지 못한다.
 * - M1: Origin이 있으면 허용 출처만. 없으면 Sec-Fetch-Site가 same-origin/none일 때만(교차 출처 no-cors GET 차단).
 */
export declare function checkProxyRequest(req: ProxyRequestInfo, target: DevServerTarget, path: string, policy: ProxyPolicy): string | null;
