// 인천(ICN) 출발 주요 목적지 공항 마스터.
// lat/lon 은 대권거리(km) 계산용 — km당 가격(가성비) 산출에 쓴다.

export const ORIGIN = { iata: 'ICN', ko: '인천', country: '대한민국', region: '국내', lat: 37.4602, lon: 126.4407 };

// 출발지로 쓸 수 있는 공항. config.json 의 extraRoutes 에 쓰려면 여기 있어야 거리가 나온다.
const ORIGINS = new Map([
  ORIGIN,
  { iata: 'GMP', ko: '김포', country: '대한민국', region: '국내', lat: 37.5583, lon: 126.7906 },
].map((a) => [a.iata, a]));

export const originAirport = (iata) => ORIGINS.get(iata) ?? { iata, ko: iata, lat: null, lon: null };

export const AIRPORTS = [
  // 국내 — 인천발이 아니라 김포발 (config.json 의 extraRoutes)
  { iata: 'CJU', ko: '제주',           country: '대한민국',     region: '국내',       lat: 33.5113, lon: 126.4930 },

  // 일본
  { iata: 'NRT', ko: '도쿄(나리타)',   country: '일본',         region: '일본',       lat: 35.7647, lon: 140.3864 },
  { iata: 'HND', ko: '도쿄(하네다)',   country: '일본',         region: '일본',       lat: 35.5494, lon: 139.7798 },
  { iata: 'KIX', ko: '오사카',         country: '일본',         region: '일본',       lat: 34.4347, lon: 135.2441 },
  { iata: 'FUK', ko: '후쿠오카',       country: '일본',         region: '일본',       lat: 33.5859, lon: 130.4506 },
  { iata: 'CTS', ko: '삿포로',         country: '일본',         region: '일본',       lat: 42.7752, lon: 141.6923 },
  { iata: 'OKA', ko: '오키나와',       country: '일본',         region: '일본',       lat: 26.1958, lon: 127.6459 },
  { iata: 'NGO', ko: '나고야',         country: '일본',         region: '일본',       lat: 34.8584, lon: 136.8054 },
  // 지방 공항. 인천발 노선이 있는 곳 위주 — 판매가 없으면 수집 시 그냥 비어 나온다.
  { iata: 'KKJ', ko: '기타큐슈',       country: '일본',         region: '일본',       lat: 33.8459, lon: 131.0349 },
  { iata: 'NGS', ko: '나가사키',       country: '일본',         region: '일본',       lat: 32.9169, lon: 129.9136 },
  { iata: 'KMJ', ko: '구마모토',       country: '일본',         region: '일본',       lat: 32.8373, lon: 130.8550 },
  { iata: 'KOJ', ko: '가고시마',       country: '일본',         region: '일본',       lat: 31.8034, lon: 130.7194 },
  { iata: 'OIT', ko: '오이타',         country: '일본',         region: '일본',       lat: 33.4794, lon: 131.7372 },
  { iata: 'HSG', ko: '사가',           country: '일본',         region: '일본',       lat: 33.1497, lon: 130.3022 },
  { iata: 'MYJ', ko: '마쓰야마',       country: '일본',         region: '일본',       lat: 33.8272, lon: 132.6997 },
  { iata: 'TAK', ko: '다카마쓰',       country: '일본',         region: '일본',       lat: 34.2142, lon: 134.0156 },
  { iata: 'TKS', ko: '도쿠시마',       country: '일본',         region: '일본',       lat: 34.1328, lon: 134.6067 },
  { iata: 'KCZ', ko: '고치',           country: '일본',         region: '일본',       lat: 33.5461, lon: 133.6694 },
  { iata: 'HIJ', ko: '히로시마',       country: '일본',         region: '일본',       lat: 34.4361, lon: 132.9194 },
  { iata: 'UBJ', ko: '야마구치·우베',  country: '일본',         region: '일본',       lat: 33.9300, lon: 131.2786 },
  { iata: 'OKJ', ko: '오카야마',       country: '일본',         region: '일본',       lat: 34.7569, lon: 133.8553 },
  { iata: 'IZO', ko: '이즈모',         country: '일본',         region: '일본',       lat: 35.4136, lon: 132.8900 },
  { iata: 'YGJ', ko: '요나고',         country: '일본',         region: '일본',       lat: 35.4922, lon: 133.2464 },
  { iata: 'KMQ', ko: '고마쓰',         country: '일본',         region: '일본',       lat: 36.3946, lon: 136.4076 },
  { iata: 'TOY', ko: '도야마',         country: '일본',         region: '일본',       lat: 36.6483, lon: 137.1875 },
  { iata: 'KIJ', ko: '니가타',         country: '일본',         region: '일본',       lat: 37.9558, lon: 139.1211 },
  { iata: 'FSZ', ko: '시즈오카',       country: '일본',         region: '일본',       lat: 34.7961, lon: 138.1875 },
  { iata: 'SDJ', ko: '센다이',         country: '일본',         region: '일본',       lat: 38.1397, lon: 140.9169 },
  { iata: 'FKS', ko: '후쿠시마',       country: '일본',         region: '일본',       lat: 37.2274, lon: 140.4306 },
  { iata: 'GAJ', ko: '야마가타',       country: '일본',         region: '일본',       lat: 38.4119, lon: 140.3711 },
  { iata: 'AOJ', ko: '아오모리',       country: '일본',         region: '일본',       lat: 40.7346, lon: 140.6908 },
  { iata: 'AXT', ko: '아키타',         country: '일본',         region: '일본',       lat: 39.6156, lon: 140.2186 },
  { iata: 'HKD', ko: '하코다테',       country: '일본',         region: '일본',       lat: 41.7700, lon: 140.8219 },
  { iata: 'AKJ', ko: '아사히카와',     country: '일본',         region: '일본',       lat: 43.6708, lon: 142.4475 },
  { iata: 'OBO', ko: '오비히로',       country: '일본',         region: '일본',       lat: 42.7333, lon: 143.2172 },
  { iata: 'KUH', ko: '구시로',         country: '일본',         region: '일본',       lat: 43.0410, lon: 144.1930 },
  { iata: 'MMB', ko: '메만베쓰',       country: '일본',         region: '일본',       lat: 43.8806, lon: 144.1640 },
  { iata: 'ISG', ko: '이시가키',       country: '일본',         region: '일본',       lat: 24.3964, lon: 124.2450 },
  { iata: 'MMY', ko: '미야코',         country: '일본',         region: '일본',       lat: 24.7828, lon: 125.2950 },
  { iata: 'ASJ', ko: '아마미',         country: '일본',         region: '일본',       lat: 28.4306, lon: 129.7125 },
  { iata: 'TSJ', ko: '쓰시마',         country: '일본',         region: '일본',       lat: 34.2849, lon: 129.3306 },
  { iata: 'FUJ', ko: '고토·후쿠에',    country: '일본',         region: '일본',       lat: 32.6663, lon: 128.8328 },

  // 중화권
  { iata: 'TPE', ko: '타이베이',       country: '대만',         region: '중화권',     lat: 25.0777, lon: 121.2328 },
  { iata: 'KHH', ko: '가오슝',         country: '대만',         region: '중화권',     lat: 22.5771, lon: 120.3499 },
  { iata: 'HKG', ko: '홍콩',           country: '홍콩',         region: '중화권',     lat: 22.3080, lon: 113.9185 },
  { iata: 'MFM', ko: '마카오',         country: '마카오',       region: '중화권',     lat: 22.1496, lon: 113.5915 },
  { iata: 'PVG', ko: '상하이',         country: '중국',         region: '중화권',     lat: 31.1443, lon: 121.8083 },
  { iata: 'PEK', ko: '베이징',         country: '중국',         region: '중화권',     lat: 40.0799, lon: 116.6031 },
  { iata: 'CAN', ko: '광저우',         country: '중국',         region: '중화권',     lat: 23.3924, lon: 113.2988 },

  // 동남아
  { iata: 'BKK', ko: '방콕',           country: '태국',         region: '동남아',     lat: 13.6900, lon: 100.7501 },
  { iata: 'CNX', ko: '치앙마이',       country: '태국',         region: '동남아',     lat: 18.7669, lon:  98.9626 },
  { iata: 'HKT', ko: '푸켓',           country: '태국',         region: '동남아',     lat:  8.1132, lon:  98.3169 },
  { iata: 'SGN', ko: '호치민',         country: '베트남',       region: '동남아',     lat: 10.8188, lon: 106.6520 },
  { iata: 'HAN', ko: '하노이',         country: '베트남',       region: '동남아',     lat: 21.2212, lon: 105.8072 },
  { iata: 'DAD', ko: '다낭',           country: '베트남',       region: '동남아',     lat: 16.0439, lon: 108.1994 },
  { iata: 'CXR', ko: '나트랑',         country: '베트남',       region: '동남아',     lat: 11.9982, lon: 109.2192 },
  { iata: 'PQC', ko: '푸꾸옥',         country: '베트남',       region: '동남아',     lat: 10.2270, lon: 103.9670 },
  { iata: 'SIN', ko: '싱가포르',       country: '싱가포르',     region: '동남아',     lat:  1.3644, lon: 103.9915 },
  { iata: 'KUL', ko: '쿠알라룸푸르',   country: '말레이시아',   region: '동남아',     lat:  2.7456, lon: 101.7099 },
  { iata: 'DPS', ko: '발리(덴파사르)', country: '인도네시아',   region: '동남아',     lat: -8.7482, lon: 115.1672 },
  { iata: 'CGK', ko: '자카르타',       country: '인도네시아',   region: '동남아',     lat: -6.1256, lon: 106.6559 },
  { iata: 'MNL', ko: '마닐라',         country: '필리핀',       region: '동남아',     lat: 14.5086, lon: 121.0198 },
  { iata: 'CEB', ko: '세부',           country: '필리핀',       region: '동남아',     lat: 10.3075, lon: 123.9793 },
  { iata: 'PNH', ko: '프놈펜',         country: '캄보디아',     region: '동남아',     lat: 11.5466, lon: 104.8441 },
  { iata: 'REP', ko: '씨엠립',         country: '캄보디아',     region: '동남아',     lat: 13.4107, lon: 103.8128 },
  { iata: 'VTE', ko: '비엔티안',       country: '라오스',       region: '동남아',     lat: 17.9883, lon: 102.5633 },

  // 중앙·남아시아
  { iata: 'ULN', ko: '울란바토르',     country: '몽골',         region: '중앙아시아', lat: 47.6431, lon: 106.8225 },
  { iata: 'TAS', ko: '타슈켄트',       country: '우즈베키스탄', region: '중앙아시아', lat: 41.2579, lon:  69.2812 },
  { iata: 'ALA', ko: '알마티',         country: '카자흐스탄',   region: '중앙아시아', lat: 43.3521, lon:  77.0405 },
  { iata: 'DEL', ko: '델리',           country: '인도',         region: '남아시아',   lat: 28.5562, lon:  77.1000 },
  { iata: 'KTM', ko: '카트만두',       country: '네팔',         region: '남아시아',   lat: 27.6966, lon:  85.3591 },
  { iata: 'CMB', ko: '콜롬보',         country: '스리랑카',     region: '남아시아',   lat:  7.1808, lon:  79.8841 },
  { iata: 'MLE', ko: '몰디브(말레)',   country: '몰디브',       region: '남아시아',   lat:  4.1918, lon:  73.5291 },

  // 중동
  { iata: 'DXB', ko: '두바이',         country: 'UAE',          region: '중동',       lat: 25.2532, lon:  55.3657 },
  { iata: 'AUH', ko: '아부다비',       country: 'UAE',          region: '중동',       lat: 24.4330, lon:  54.6511 },
  { iata: 'DOH', ko: '도하',           country: '카타르',       region: '중동',       lat: 25.2731, lon:  51.6081 },

  // 유럽
  { iata: 'IST', ko: '이스탄불',       country: '튀르키예',     region: '유럽',       lat: 41.2753, lon:  28.7519 },
  { iata: 'LHR', ko: '런던',           country: '영국',         region: '유럽',       lat: 51.4700, lon:  -0.4543 },
  { iata: 'CDG', ko: '파리',           country: '프랑스',       region: '유럽',       lat: 49.0097, lon:   2.5479 },
  { iata: 'FRA', ko: '프랑크푸르트',   country: '독일',         region: '유럽',       lat: 50.0379, lon:   8.5622 },
  { iata: 'MUC', ko: '뮌헨',           country: '독일',         region: '유럽',       lat: 48.3537, lon:  11.7750 },
  { iata: 'AMS', ko: '암스테르담',     country: '네덜란드',     region: '유럽',       lat: 52.3105, lon:   4.7683 },
  { iata: 'FCO', ko: '로마',           country: '이탈리아',     region: '유럽',       lat: 41.8003, lon:  12.2389 },
  { iata: 'MXP', ko: '밀라노',         country: '이탈리아',     region: '유럽',       lat: 45.6301, lon:   8.7255 },
  { iata: 'BCN', ko: '바르셀로나',     country: '스페인',       region: '유럽',       lat: 41.2974, lon:   2.0833 },
  { iata: 'MAD', ko: '마드리드',       country: '스페인',       region: '유럽',       lat: 40.4719, lon:  -3.5626 },
  { iata: 'LIS', ko: '리스본',         country: '포르투갈',     region: '유럽',       lat: 38.7742, lon:  -9.1342 },
  { iata: 'ZRH', ko: '취리히',         country: '스위스',       region: '유럽',       lat: 47.4647, lon:   8.5492 },
  { iata: 'VIE', ko: '빈',             country: '오스트리아',   region: '유럽',       lat: 48.1103, lon:  16.5697 },
  { iata: 'PRG', ko: '프라하',         country: '체코',         region: '유럽',       lat: 50.1008, lon:  14.2600 },
  { iata: 'BUD', ko: '부다페스트',     country: '헝가리',       region: '유럽',       lat: 47.4369, lon:  19.2556 },
  { iata: 'WAW', ko: '바르샤바',       country: '폴란드',       region: '유럽',       lat: 52.1657, lon:  20.9671 },
  { iata: 'HEL', ko: '헬싱키',         country: '핀란드',       region: '유럽',       lat: 60.3172, lon:  24.9633 },

  // 미주
  { iata: 'LAX', ko: '로스앤젤레스',   country: '미국',         region: '미주',       lat: 33.9416, lon: -118.4085 },
  { iata: 'SFO', ko: '샌프란시스코',   country: '미국',         region: '미주',       lat: 37.6213, lon: -122.3790 },
  { iata: 'SEA', ko: '시애틀',         country: '미국',         region: '미주',       lat: 47.4502, lon: -122.3088 },
  { iata: 'JFK', ko: '뉴욕',           country: '미국',         region: '미주',       lat: 40.6413, lon:  -73.7781 },
  { iata: 'ORD', ko: '시카고',         country: '미국',         region: '미주',       lat: 41.9742, lon:  -87.9073 },
  { iata: 'HNL', ko: '하와이(호놀룰루)', country: '미국',       region: '미주',       lat: 21.3187, lon: -157.9224 },
  { iata: 'YVR', ko: '밴쿠버',         country: '캐나다',       region: '미주',       lat: 49.1967, lon: -123.1815 },
  { iata: 'YYZ', ko: '토론토',         country: '캐나다',       region: '미주',       lat: 43.6777, lon:  -79.6248 },

  // 오세아니아·태평양
  { iata: 'GUM', ko: '괌',             country: '미국령',       region: '오세아니아', lat: 13.4839, lon: 144.7970 },
  { iata: 'SPN', ko: '사이판',         country: '미국령',       region: '오세아니아', lat: 15.1190, lon: 145.7290 },
  { iata: 'SYD', ko: '시드니',         country: '호주',         region: '오세아니아', lat: -33.9399, lon: 151.1753 },
  { iata: 'MEL', ko: '멜버른',         country: '호주',         region: '오세아니아', lat: -37.6690, lon: 144.8410 },
  { iata: 'BNE', ko: '브리즈번',       country: '호주',         region: '오세아니아', lat: -27.3842, lon: 153.1175 },
  { iata: 'AKL', ko: '오클랜드',       country: '뉴질랜드',     region: '오세아니아', lat: -37.0082, lon: 174.7850 },
  { iata: 'NAN', ko: '난디',           country: '피지',         region: '오세아니아', lat: -17.7554, lon: 177.4434 },

  // ── 중화권 보강
  { iata: 'SZX', ko: '선전',           country: '중국',         region: '중화권',     lat: 22.6393, lon: 113.8107 },
  { iata: 'CTU', ko: '청두',           country: '중국',         region: '중화권',     lat: 30.5785, lon: 103.9471 },
  { iata: 'XIY', ko: '시안',           country: '중국',         region: '중화권',     lat: 34.4471, lon: 108.7516 },
  { iata: 'HGH', ko: '항저우',         country: '중국',         region: '중화권',     lat: 30.2295, lon: 120.4344 },
  { iata: 'NKG', ko: '난징',           country: '중국',         region: '중화권',     lat: 31.7420, lon: 118.8622 },
  { iata: 'TAO', ko: '칭다오',         country: '중국',         region: '중화권',     lat: 36.3614, lon: 120.0946 },
  { iata: 'TSN', ko: '톈진',           country: '중국',         region: '중화권',     lat: 39.1244, lon: 117.3462 },
  { iata: 'WUH', ko: '우한',           country: '중국',         region: '중화권',     lat: 30.7838, lon: 114.2081 },
  { iata: 'CKG', ko: '충칭',           country: '중국',         region: '중화권',     lat: 29.7192, lon: 106.6417 },
  { iata: 'KMG', ko: '쿤밍',           country: '중국',         region: '중화권',     lat: 25.1019, lon: 102.9292 },
  { iata: 'HRB', ko: '하얼빈',         country: '중국',         region: '중화권',     lat: 45.6234, lon: 126.2500 },
  { iata: 'SHE', ko: '선양',           country: '중국',         region: '중화권',     lat: 41.6398, lon: 123.4833 },
  { iata: 'DLC', ko: '다롄',           country: '중국',         region: '중화권',     lat: 38.9657, lon: 121.5386 },
  { iata: 'CSX', ko: '창사',           country: '중국',         region: '중화권',     lat: 28.1892, lon: 113.2196 },
  { iata: 'XMN', ko: '샤먼',           country: '중국',         region: '중화권',     lat: 24.5440, lon: 118.1277 },
  { iata: 'SYX', ko: '싼야',           country: '중국',         region: '중화권',     lat: 18.3029, lon: 109.4125 },
  { iata: 'HAK', ko: '하이커우',       country: '중국',         region: '중화권',     lat: 19.9349, lon: 110.4589 },
  { iata: 'YNT', ko: '옌타이',         country: '중국',         region: '중화권',     lat: 37.6647, lon: 120.9822 },
  { iata: 'WEH', ko: '웨이하이',       country: '중국',         region: '중화권',     lat: 37.1871, lon: 122.2289 },

  // ── 동남아 보강
  { iata: 'DMK', ko: '방콕(돈므앙)',   country: '태국',         region: '동남아',     lat: 13.9126, lon: 100.6068 },
  { iata: 'KBV', ko: '끄라비',         country: '태국',         region: '동남아',     lat:  8.0992, lon:  98.9862 },
  { iata: 'USM', ko: '코사무이',       country: '태국',         region: '동남아',     lat:  9.5479, lon: 100.0623 },
  { iata: 'UTP', ko: '우타파오·파타야', country: '태국',        region: '동남아',     lat: 12.6799, lon: 101.0050 },
  { iata: 'HDY', ko: '핫야이',         country: '태국',         region: '동남아',     lat:  6.9333, lon: 100.3928 },
  { iata: 'PEN', ko: '페낭',           country: '말레이시아',   region: '동남아',     lat:  5.2971, lon: 100.2769 },
  { iata: 'LGK', ko: '랑카위',         country: '말레이시아',   region: '동남아',     lat:  6.3298, lon:  99.7287 },
  { iata: 'BKI', ko: '코타키나발루',   country: '말레이시아',   region: '동남아',     lat:  5.9372, lon: 116.0511 },
  { iata: 'SUB', ko: '수라바야',       country: '인도네시아',   region: '동남아',     lat: -7.3798, lon: 112.7869 },
  { iata: 'BWN', ko: '브루나이',       country: '브루나이',     region: '동남아',     lat:  4.9442, lon: 114.9283 },
  { iata: 'RGN', ko: '양곤',           country: '미얀마',       region: '동남아',     lat: 16.9073, lon:  96.1332 },
  { iata: 'CRK', ko: '클라크',         country: '필리핀',       region: '동남아',     lat: 15.1860, lon: 120.5600 },
  { iata: 'KLO', ko: '칼리보·보라카이', country: '필리핀',      region: '동남아',     lat: 11.6794, lon: 122.3762 },
  { iata: 'TAG', ko: '보홀',           country: '필리핀',       region: '동남아',     lat:  9.6641, lon: 123.8531 },
  { iata: 'PPS', ko: '푸에르토프린세사', country: '필리핀',     region: '동남아',     lat:  9.7421, lon: 118.7590 },
  { iata: 'DVO', ko: '다바오',         country: '필리핀',       region: '동남아',     lat:  7.1255, lon: 125.6456 },
  { iata: 'HUI', ko: '후에',           country: '베트남',       region: '동남아',     lat: 16.4015, lon: 107.7025 },
  { iata: 'VII', ko: '빈',             country: '베트남',       region: '동남아',     lat: 18.7376, lon: 105.6708 },

  // ── 남아시아 보강
  { iata: 'BOM', ko: '뭄바이',         country: '인도',         region: '남아시아',   lat: 19.0887, lon:  72.8679 },
  { iata: 'MAA', ko: '첸나이',         country: '인도',         region: '남아시아',   lat: 12.9941, lon:  80.1709 },
  { iata: 'BLR', ko: '벵갈루루',       country: '인도',         region: '남아시아',   lat: 13.1986, lon:  77.7066 },
  { iata: 'HYD', ko: '하이데라바드',   country: '인도',         region: '남아시아',   lat: 17.2403, lon:  78.4294 },
  { iata: 'CCU', ko: '콜카타',         country: '인도',         region: '남아시아',   lat: 22.6547, lon:  88.4467 },
  { iata: 'DAC', ko: '다카',           country: '방글라데시',   region: '남아시아',   lat: 23.8433, lon:  90.3978 },
  { iata: 'ISB', ko: '이슬라마바드',   country: '파키스탄',     region: '남아시아',   lat: 33.5490, lon:  72.8256 },

  // ── 중동 보강
  { iata: 'RUH', ko: '리야드',         country: '사우디',       region: '중동',       lat: 24.9576, lon:  46.6988 },
  { iata: 'JED', ko: '제다',           country: '사우디',       region: '중동',       lat: 21.6796, lon:  39.1565 },
  { iata: 'KWI', ko: '쿠웨이트',       country: '쿠웨이트',     region: '중동',       lat: 29.2266, lon:  47.9689 },
  { iata: 'BAH', ko: '바레인',         country: '바레인',       region: '중동',       lat: 26.2708, lon:  50.6336 },
  { iata: 'MCT', ko: '무스카트',       country: '오만',         region: '중동',       lat: 23.5933, lon:  58.2844 },
  { iata: 'TLV', ko: '텔아비브',       country: '이스라엘',     region: '중동',       lat: 32.0114, lon:  34.8867 },

  // ── 유럽 보강
  { iata: 'CPH', ko: '코펜하겐',       country: '덴마크',       region: '유럽',       lat: 55.6180, lon:  12.6560 },
  { iata: 'ARN', ko: '스톡홀름',       country: '스웨덴',       region: '유럽',       lat: 59.6519, lon:  17.9186 },
  { iata: 'OSL', ko: '오슬로',         country: '노르웨이',     region: '유럽',       lat: 60.1976, lon:  11.1004 },
  { iata: 'DUB', ko: '더블린',         country: '아일랜드',     region: '유럽',       lat: 53.4213, lon:  -6.2701 },
  { iata: 'MAN', ko: '맨체스터',       country: '영국',         region: '유럽',       lat: 53.3537, lon:  -2.2750 },
  { iata: 'BRU', ko: '브뤼셀',         country: '벨기에',       region: '유럽',       lat: 50.9014, lon:   4.4844 },
  { iata: 'GVA', ko: '제네바',         country: '스위스',       region: '유럽',       lat: 46.2381, lon:   6.1090 },
  { iata: 'ATH', ko: '아테네',         country: '그리스',       region: '유럽',       lat: 37.9364, lon:  23.9445 },
  { iata: 'OPO', ko: '포르투',         country: '포르투갈',     region: '유럽',       lat: 41.2481, lon:  -8.6814 },
  { iata: 'VCE', ko: '베네치아',       country: '이탈리아',     region: '유럽',       lat: 45.5053, lon:  12.3519 },
  { iata: 'NAP', ko: '나폴리',         country: '이탈리아',     region: '유럽',       lat: 40.8860, lon:  14.2908 },
  { iata: 'KRK', ko: '크라쿠프',       country: '폴란드',       region: '유럽',       lat: 50.0777, lon:  19.7848 },
  { iata: 'ZAG', ko: '자그레브',       country: '크로아티아',   region: '유럽',       lat: 45.7429, lon:  16.0688 },
  { iata: 'OTP', ko: '부쿠레슈티',     country: '루마니아',     region: '유럽',       lat: 44.5711, lon:  26.0850 },
  { iata: 'TLL', ko: '탈린',           country: '에스토니아',   region: '유럽',       lat: 59.4133, lon:  24.8328 },
  { iata: 'RIX', ko: '리가',           country: '라트비아',     region: '유럽',       lat: 56.9236, lon:  23.9711 },

  // ── 미주 보강
  { iata: 'BOS', ko: '보스턴',         country: '미국',         region: '미주',       lat: 42.3656, lon:  -71.0096 },
  { iata: 'IAD', ko: '워싱턴DC',       country: '미국',         region: '미주',       lat: 38.9531, lon:  -77.4565 },
  { iata: 'ATL', ko: '애틀랜타',       country: '미국',         region: '미주',       lat: 33.6407, lon:  -84.4277 },
  { iata: 'DFW', ko: '댈러스',         country: '미국',         region: '미주',       lat: 32.8998, lon:  -97.0403 },
  { iata: 'LAS', ko: '라스베이거스',   country: '미국',         region: '미주',       lat: 36.0840, lon: -115.1537 },
  { iata: 'SAN', ko: '샌디에이고',     country: '미국',         region: '미주',       lat: 32.7338, lon: -117.1933 },
  { iata: 'PDX', ko: '포틀랜드',       country: '미국',         region: '미주',       lat: 45.5898, lon: -122.5951 },
  { iata: 'YYC', ko: '캘거리',         country: '캐나다',       region: '미주',       lat: 51.1315, lon: -114.0106 },
  { iata: 'YUL', ko: '몬트리올',       country: '캐나다',       region: '미주',       lat: 45.4706, lon:  -73.7408 },
  { iata: 'MEX', ko: '멕시코시티',     country: '멕시코',       region: '미주',       lat: 19.4363, lon:  -99.0721 },
  { iata: 'CUN', ko: '칸쿤',           country: '멕시코',       region: '미주',       lat: 21.0365, lon:  -86.8771 },
  { iata: 'GRU', ko: '상파울루',       country: '브라질',       region: '미주',       lat: -23.4356, lon: -46.4731 },
  { iata: 'LIM', ko: '리마',           country: '페루',         region: '미주',       lat: -12.0219, lon: -77.1143 },
  { iata: 'SCL', ko: '산티아고',       country: '칠레',         region: '미주',       lat: -33.3930, lon: -70.7858 },

  // ── 오세아니아 보강
  { iata: 'PER', ko: '퍼스',           country: '호주',         region: '오세아니아', lat: -31.9403, lon: 115.9669 },
  { iata: 'ADL', ko: '애들레이드',     country: '호주',         region: '오세아니아', lat: -34.9450, lon: 138.5306 },
  { iata: 'CHC', ko: '크라이스트처치', country: '뉴질랜드',     region: '오세아니아', lat: -43.4894, lon: 172.5322 },
  { iata: 'PPT', ko: '타히티',         country: '프렌치폴리네시아', region: '오세아니아', lat: -17.5537, lon: -149.6070 },

  // ── 중앙아시아·코카서스 보강
  { iata: 'GYD', ko: '바쿠',           country: '아제르바이잔', region: '중앙아시아', lat: 40.4675, lon:  50.0467 },
  { iata: 'TBS', ko: '트빌리시',       country: '조지아',       region: '중앙아시아', lat: 41.6692, lon:  44.9547 },
  { iata: 'FRU', ko: '비슈케크',       country: '키르기스스탄', region: '중앙아시아', lat: 43.0613, lon:  74.4776 },
  { iata: 'VVO', ko: '블라디보스토크', country: '러시아',       region: '중앙아시아', lat: 43.3990, lon: 132.1483 },

  // ── 아프리카
  { iata: 'CAI', ko: '카이로',         country: '이집트',       region: '아프리카',   lat: 30.1219, lon:  31.4056 },
  { iata: 'ADD', ko: '아디스아바바',   country: '에티오피아',   region: '아프리카',   lat:  8.9779, lon:  38.7993 },
  { iata: 'JNB', ko: '요하네스버그',   country: '남아프리카',   region: '아프리카',   lat: -26.1392, lon: 28.2460 },
  { iata: 'NBO', ko: '나이로비',       country: '케냐',         region: '아프리카',   lat: -1.3192, lon:  36.9278 },
];

const BY_IATA = new Map(AIRPORTS.map((a) => [a.iata, a]));

export function airport(iata) {
  return BY_IATA.get(iata) ?? { iata, ko: iata, country: '?', region: '기타', lat: null, lon: null };
}

/** 두 지점 사이 대권거리(km). 좌표가 없으면 null. */
export function distanceKm(a, b) {
  if (a?.lat == null || b?.lat == null) return null;
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

/** 출발지(기본 ICN)에서 목적지까지 거리(km) */
export function distanceFromOrigin(iata, origin = ORIGIN.iata) {
  return distanceKm(originAirport(origin), airport(iata));
}

export const REGIONS = [...new Set(AIRPORTS.map((a) => a.region))];
