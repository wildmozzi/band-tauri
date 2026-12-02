import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { Connect, Plugin } from 'vite';
import { type ProxyPolicy } from '../src/shared/lib/devServerTarget.ts';
/** 밴드 서버 포트: 기본 8080, server/.env의 PORT, 환경 변수 BAND_DEV_PROXY_PORTS(쉼표 구분) */
export declare function resolveAllowedPorts(serverDir: string, env?: NodeJS.ProcessEnv): Set<number>;
/** 개발 페이지 자신의 출처들: http(s)://{localhost,127.0.0.1,[::1],이 PC의 IPv4}:<개발 서버 포트> + Tauri 출처 */
export declare function devOrigins(port: number): Set<string>;
/** 프록시 처리기(미들웨어·업그레이드). 플러그인과 재현 테스트(bandServerProxy.test)가 같이 쓴다 */
export declare function createBandServerProxyHandlers(getPolicy: () => ProxyPolicy): {
    middleware: Connect.NextHandleFunction;
    onUpgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
};
/**
 * @param serverDir 로컬 서버 폴더(인증서 `certs/{cert,key}.pem`이 있으면 기본 스킴을 https로 — server/src/index.ts와 같은 규칙)
 */
export declare function bandServerProxy(serverDir: string): Plugin;
