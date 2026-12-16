// 감시할 노선 목록. 브라우저에서도 쓰므로 파일이나 환경변수를 읽지 않는다.

/**
 * 감시할 노선 전부. 기본 출발지(origin) × destinations 에,
 * 출발지가 다른 노선(extraRoutes — 예: 김포→제주)을 더한 것이다.
 * 추가 노선을 앞에 둬서 첫 묶음에 바로 들어오게 한다.
 */
export function allRoutes(cfg) {
  return [
    ...(cfg.extraRoutes ?? []).map((r) => ({ origin: r.origin, destination: r.destination })),
    ...(cfg.destinations ?? []).map((destination) => ({ origin: cfg.origin, destination })),
  ];
}

/** 목적지만 알 때의 출발지. 기본 출발지 노선이 있으면 그쪽이 우선이다. */
export function originFor(cfg, destination) {
  if (cfg.destinations?.includes(destination)) return cfg.origin;
  return cfg.extraRoutes?.find((r) => r.destination === destination)?.origin ?? cfg.origin;
}
