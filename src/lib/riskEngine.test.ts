import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyWind,
  classifyRain,
  classifySnow,
  evaluateWeatherRisk,
  compareRoutesForSafety,
  rankAndRecommendRoutes,
  summarizeRouteCheckpoints,
  type AnalyzedRoute,
  type Checkpoint,
} from './riskEngine.ts';
import {
  haversineMiles,
  sampleCheckpointsAlongLine,
  findClosestForecastHourIndex,
  parseOsrmSteps,
  interpolateRoutePositionAtMile,
  projectGpsOntoRoute,
  convertMpsToMph,
  milesToKm,
  mphToKmh,
  isNightTime,
  splitPolylineAtMile,
  calculateRemainingNavigationMetrics,
  reorderStopsList,
  swapWaypoints,
  isSamePinTarget,
  findUpcomingHazardAtMile,
} from './routeGeometry.ts';
import { isHazardAlertLevel } from './hazardAudio.ts';

test('wind classification matches PDF thresholds', () => {
  assert.equal(classifyWind(24.9), 'Low');
  assert.equal(classifyWind(25), 'Moderate');
  assert.equal(classifyWind(34.9), 'Moderate');
  assert.equal(classifyWind(35), 'High');
  assert.equal(classifyWind(44.9), 'High');
  assert.equal(classifyWind(45), 'Severe');
  assert.equal(classifyWind(54.9), 'Severe');
  assert.equal(classifyWind(55), 'No Travel');
});

test('rain and snow classification match PDF thresholds', () => {
  assert.equal(classifyRain(0.09), 'Low');
  assert.equal(classifyRain(0.1), 'Moderate');
  assert.equal(classifyRain(0.25), 'High');
  assert.equal(classifyRain(0.5), 'Severe');
  assert.equal(classifyRain(1.0), 'No Travel');

  assert.equal(classifySnow(0.49), 'Low');
  assert.equal(classifySnow(0.5), 'Moderate');
  assert.equal(classifySnow(1.0), 'High');
  assert.equal(classifySnow(2.0), 'Severe');
  assert.equal(classifySnow(3.0), 'No Travel');
});

test('worst-of-three rule takes highest hazard factor', () => {
  const res = evaluateWeatherRisk(10, 0.6, 0.1, 20000);
  assert.equal(res.level, 'Severe');
  assert.equal(res.dominantFactor, 'Rain');
  assert.equal(res.weightEscalated, false);
});

test('load weight rules escalate wind hazards accurately', () => {
  // Rule 1: Wind >= 55 is No Travel regardless of weight (even 0 lbs)
  const extremeWind = evaluateWeatherRisk(55, 0, 0, 0);
  assert.equal(extremeWind.level, 'No Travel');

  // Rule 2: Wind 45-54 + weight > 30,000 => No Travel
  const heavyAt48 = evaluateWeatherRisk(48, 0, 0, 30001);
  assert.equal(heavyAt48.level, 'No Travel');
  assert.equal(heavyAt48.weightEscalated, true);

  const boundary30k = evaluateWeatherRisk(48, 0, 0, 30000);
  assert.equal(boundary30k.level, 'Severe');
  assert.equal(boundary30k.weightEscalated, false);

  // Rule 3: Wind 35-44 + weight > 40,000 => Severe
  const heavyAt38 = evaluateWeatherRisk(38, 0, 0, 40001);
  assert.equal(heavyAt38.level, 'Severe');
  assert.equal(heavyAt38.weightEscalated, true);

  const boundary40k = evaluateWeatherRisk(38, 0, 0, 40000);
  assert.equal(boundary40k.level, 'High');
  assert.equal(boundary40k.weightEscalated, false);
});

test('route comparison strictly prioritizes safety before travel duration', () => {
  const makeRoute = (
    id: string,
    overrides: Partial<AnalyzedRoute['summary']>
  ): AnalyzedRoute => ({
    id,
    name: `Route ${id}`,
    corridorLabel: 'I-90',
    color: '#0284C7',
    geometry: [],
    checkpoints: [],
    steps: [],
    isRecommended: false,
    recommendationReason: '',
    rank: 0,
    summary: {
      totalMiles: 400,
      durationMinutes: 360,
      noTravelMiles: 0,
      severeMiles: 0,
      highMiles: 0,
      moderateMiles: 0,
      lowMiles: 400,
      averageRisk: 1.0,
      maxRiskLevel: 'Low',
      checkpointCount: 16,
      weightEscalatedCount: 0,
      missingWeatherCount: 0,
      ...overrides,
    },
  });

  // Shorter/faster route has 25 severe miles; longer route has 0 severe miles -> longer wins
  const fastDangerous = makeRoute('A', { durationMinutes: 300, severeMiles: 25, highMiles: 0 });
  const longerSafe = makeRoute('B', { durationMinutes: 420, severeMiles: 0, highMiles: 50 });

  assert.ok(compareRoutesForSafety(longerSafe, fastDangerous) < 0);

  // Equal severe miles -> fewest high miles wins
  const routeC = makeRoute('C', { severeMiles: 0, highMiles: 25, averageRisk: 1.5 });
  const routeD = makeRoute('D', { severeMiles: 0, highMiles: 50, averageRisk: 1.2 });
  assert.ok(compareRoutesForSafety(routeC, routeD) < 0);

  // Equal severe & high -> lowest avg risk wins
  const routeE = makeRoute('E', { severeMiles: 0, highMiles: 25, averageRisk: 1.4, durationMinutes: 450 });
  const routeF = makeRoute('F', { severeMiles: 0, highMiles: 25, averageRisk: 1.9, durationMinutes: 350 });
  assert.ok(compareRoutesForSafety(routeE, routeF) < 0);

  // Equal safety -> shortest duration wins
  const ranked = rankAndRecommendRoutes([fastDangerous, longerSafe]);
  assert.equal(ranked[0].id, 'B');
  assert.equal(ranked[0].isRecommended, true);
  assert.equal(ranked[1].isRecommended, false);
});

test('checkpoint sampling conserves total mileage and computes valid ETAs', () => {
  // Approx 100-mile straight corridor
  const coords: [number, number][] = [
    [-87.6298, 41.8781],
    [-89.0, 42.5],
    [-90.5, 43.2],
  ];
  const approxDistMiles =
    haversineMiles(41.8781, -87.6298, 42.5, -89.0) +
    haversineMiles(42.5, -89.0, 43.2, -90.5);
  const meters = approxDistMiles * 1609.344;
  const seconds = 7200; // 2 hours
  const departure = '2026-12-10T08:00:00.000Z';

  const sampled = sampleCheckpointsAlongLine(coords, meters, seconds, departure, 25);
  assert.ok(sampled.points.length >= 5);
  assert.equal(sampled.points[0].mileMarker, 0);

  const sumSegMiles = sampled.points.reduce((acc, p) => acc + p.segmentMiles, 0);
  assert.ok(Math.abs(sumSegMiles - sampled.totalMiles) < 0.25);

  const lastEta = new Date(sampled.points[sampled.points.length - 1].etaIso).getTime();
  const expectedArrival = new Date(departure).getTime() + seconds * 1000;
  assert.ok(Math.abs(lastEta - expectedArrival) < 2000);
});

test('summarizeRouteCheckpoints aggregates miles accurately', () => {
  const makeCp = (mile: number, seg: number, wind: number): Checkpoint => ({
    id: `cp-${mile}`,
    index: mile,
    mileMarker: mile,
    segmentMiles: seg,
    lat: 42,
    lon: -88,
    etaIso: '2026-12-10T10:00:00.000Z',
    weatherAvailable: true,
    weather: { windMph: wind, rainInHr: 0, snowInHr: 0, tempF: 32, weatherCode: 0 },
    risk: evaluateWeatherRisk(wind, 0, 0, 45000),
  });

  const cps = [
    makeCp(0, 12.5, 15), // Low
    makeCp(25, 25, 38), // High -> escalated to Severe (>40k lbs)
    makeCp(50, 12.5, 28), // Moderate
  ];
  const summary = summarizeRouteCheckpoints(cps, 50, 60);
  assert.equal(summary.severeMiles, 25);
  assert.equal(summary.moderateMiles, 12.5);
  assert.equal(summary.lowMiles, 12.5);
  assert.equal(summary.weightEscalatedCount, 1);
  assert.equal(summary.maxRiskLevel, 'Severe');
});

test('findClosestForecastHourIndex matches GMT Open-Meteo timestamps', () => {
  const times = ['2026-12-10T00:00', '2026-12-10T01:00', '2026-12-10T02:00'];
  assert.equal(findClosestForecastHourIndex(times, '2026-12-10T01:20:00.000Z'), 1);
  assert.equal(findClosestForecastHourIndex(times, '2026-12-10T01:45:00.000Z'), 2);
});

test('parseOsrmSteps produces turn-by-turn instructions with cumulative miles', () => {
  const steps = parseOsrmSteps(
    [
      {
        distance: 1609.344,
        duration: 120,
        name: 'South Federal Street',
        maneuver: { type: 'depart', location: [-87.6298, 41.8781] },
      },
      {
        distance: 16093.44,
        duration: 900,
        name: 'Interstate 94',
        ref: 'I-94',
        maneuver: { type: 'merge', modifier: 'left', location: [-87.65, 41.89] },
      },
      {
        distance: 0,
        duration: 0,
        name: '',
        maneuver: { type: 'arrive', location: [-93.265, 44.9778] },
      },
    ],
    11
  );

  assert.equal(steps.length, 3);
  assert.equal(steps[0].instruction, 'Depart on South Federal Street');
  assert.equal(steps[0].startMile, 0);
  assert.equal(steps[0].endMile, 1);
  assert.equal(steps[1].instruction, 'Merge left onto I-94 (Interstate 94)');
  assert.equal(steps[1].startMile, 1);
  assert.equal(steps[2].instruction, 'Arrive at destination');
  assert.equal(steps[2].endMile, 11);
});

test('interpolateRoutePositionAtMile interpolates midpoint and bearing cleanly', () => {
  const pos = interpolateRoutePositionAtMile(
    [
      [41.0, -87.0],
      [43.0, -87.0],
    ],
    100,
    50
  );
  assert.ok(Math.abs(pos.lat - 42.0) < 0.05);
  assert.ok(Math.abs(pos.lon - -87.0) < 0.05);
  assert.ok(pos.bearingDeg < 5 || pos.bearingDeg > 355);
});

test('projectGpsOntoRoute tracks on-route progress, off-route deviation, and arrival', () => {
  const polyline: [number, number][] = [
    [41.0, -87.0],
    [42.0, -87.0],
  ];
  const totalMiles = haversineMiles(41.0, -87.0, 42.0, -87.0);
  const steps = parseOsrmSteps(
    [
      {
        distance: (totalMiles * 0.4) * 1609.344,
        duration: 1800,
        name: 'I-90 North',
        maneuver: { type: 'depart', location: [-87.0, 41.0] },
      },
      {
        distance: (totalMiles * 0.6) * 1609.344,
        duration: 2400,
        name: 'I-94 West',
        maneuver: { type: 'fork', modifier: 'slight left', location: [-87.0, 41.4] },
      },
      {
        distance: 0,
        duration: 0,
        name: '',
        maneuver: { type: 'arrive', location: [-87.0, 42.0] },
      },
    ],
    totalMiles
  );

  // Midpoint right on the route (step 1: I-94 West)
  const onRoute = projectGpsOntoRoute(polyline, steps, totalMiles, 41.6, -87.0);
  assert.equal(onRoute.isOffRoute, false);
  assert.equal(onRoute.hasArrived, false);
  assert.equal(onRoute.currentStepIndex, 1);
  assert.ok(onRoute.offRouteMiles < 0.05);
  assert.ok(Math.abs(onRoute.mileAlongRoute - totalMiles * 0.6) < 0.5);

  // Off-route by ~5 miles east
  const offRoute = projectGpsOntoRoute(polyline, steps, totalMiles, 41.5, -86.9);
  assert.equal(offRoute.isOffRoute, true);
  assert.ok(offRoute.offRouteMiles > 4.5);

  // Arrival near endpoint
  const arrived = projectGpsOntoRoute(polyline, steps, totalMiles, 41.999, -87.0);
  assert.equal(arrived.isOffRoute, false);
  assert.equal(arrived.hasArrived, true);

  assert.equal(convertMpsToMph(26.8224), 60);
  assert.equal(convertMpsToMph(null), null);
});

test('splitPolylineAtMile splits route into traveled and remaining paths cleanly', () => {
  const poly: [number, number][] = [
    [41.0, -87.0],
    [42.0, -87.0],
    [43.0, -87.0],
  ];
  const split = splitPolylineAtMile(poly, 140, 70);
  assert.ok(split.traveled.length >= 2);
  assert.ok(split.remaining.length >= 2);
  assert.ok(Math.abs(split.traveled[split.traveled.length - 1][0] - 42.0) < 0.05);
  assert.ok(Math.abs(split.remaining[0][0] - 42.0) < 0.05);
});

test('calculateRemainingNavigationMetrics computes km/mi and live ETA accurately', () => {
  const metrics = calculateRemainingNavigationMetrics(
    200,
    240, // 50 mph avg
    100,
    60, // moving at 60 mph live
    Date.UTC(2026, 11, 10, 12, 0, 0)
  );
  assert.equal(metrics.remainingMiles, 100);
  assert.equal(metrics.remainingKm, 160.9);
  assert.equal(metrics.remainingMinutes, 100);
  assert.equal(metrics.etaIso, '2026-12-10T13:40:00.000Z');
  assert.equal(milesToKm(100), 160.9);
  assert.equal(mphToKmh(60), 97);

  // Automatic Day/Night clock check (independent of theme toggle)
  assert.equal(isNightTime(new Date(2026, 5, 10, 14, 0)), false);
  assert.equal(isNightTime(new Date(2026, 5, 10, 21, 30)), true);
  assert.equal(isNightTime(new Date(2026, 5, 10, 4, 15)), true);

  // Hazard alert coverage
  assert.equal(isHazardAlertLevel('Low'), false);
  assert.equal(isHazardAlertLevel('Moderate'), true);
  assert.equal(isHazardAlertLevel('High'), true);
  assert.equal(isHazardAlertLevel('Severe'), true);
  assert.equal(isHazardAlertLevel('No Travel'), true);
});

test('multi-stop ordering, swapping, and pin target matching preserve sequence accurately', () => {
  const stops = [
    { id: 's1', label: 'Madison, WI', lat: 43.0731, lon: -89.4012 },
    { id: 's2', label: 'Eau Claire, WI', lat: 44.8113, lon: -91.4985 },
    { id: 's3', label: 'Rochester, MN', lat: 44.0121, lon: -92.4802 },
  ];

  const movedDown = reorderStopsList(stops, 0, 1);
  assert.deepEqual(
    movedDown.map((s) => s.label),
    ['Eau Claire, WI', 'Madison, WI', 'Rochester, MN']
  );

  const movedUp = reorderStopsList(movedDown, 2, -1);
  assert.deepEqual(
    movedUp.map((s) => s.label),
    ['Eau Claire, WI', 'Rochester, MN', 'Madison, WI']
  );

  // Out-of-bounds moves are safe no-ops
  assert.deepEqual(reorderStopsList(stops, 0, -1), stops);
  assert.deepEqual(reorderStopsList(stops, 2, 1), stops);

  const swapped = swapWaypoints(
    { label: 'Chicago, IL', lat: 41.8781, lon: -87.6298 },
    stops,
    { label: 'Minneapolis, MN', lat: 44.9778, lon: -93.265 }
  );
  assert.equal(swapped.from.label, 'Minneapolis, MN');
  assert.equal(swapped.to.label, 'Chicago, IL');
  assert.deepEqual(
    swapped.stops.map((s) => s.label),
    ['Rochester, MN', 'Eau Claire, WI', 'Madison, WI']
  );

  assert.equal(isSamePinTarget('from', 'from'), true);
  assert.equal(isSamePinTarget('from', 'to'), false);
  assert.equal(isSamePinTarget({ stopIndex: 1 }, { stopIndex: 1 }), true);
  assert.equal(isSamePinTarget({ stopIndex: 1 }, { stopIndex: 2 }), false);
  assert.equal(isSamePinTarget(null, 'from'), false);
});

test('findUpcomingHazardAtMile selects worst hazard inside active lookahead window', () => {
  const cps = [
    { mileMarker: 0, risk: { level: 'Low', numericScore: 1, reason: 'Clear' } },
    { mileMarker: 40, risk: { level: 'Moderate', numericScore: 2, reason: 'Wind 28 mph' } },
    { mileMarker: 60, risk: { level: 'Severe', numericScore: 4, reason: 'Wind 48 mph' } },
    { mileMarker: 150, risk: { level: 'No Travel', numericScore: 5, reason: 'Wind 58 mph' } },
  ];

  // At mile 10 -> 40 is 30 mi ahead (within 35 mi window), 60 is outside
  const early = findUpcomingHazardAtMile(cps, 10);
  assert.ok(early);
  assert.equal(early.checkpoint.mileMarker, 40);
  assert.equal(early.milesAhead, 30);

  // At mile 36 -> both 40 (Moderate) and 60 (Severe) are inside window -> Severe wins
  const approachingSevere = findUpcomingHazardAtMile(cps, 36);
  assert.ok(approachingSevere);
  assert.equal(approachingSevere.checkpoint.mileMarker, 60);
  assert.equal(approachingSevere.checkpoint.risk.level, 'Severe');

  // At mile 80 -> outside all hazard windows
  assert.equal(findUpcomingHazardAtMile(cps, 80), null);
});

test('Google Maps distance formatting, forward chase camera, and OSRM slow-zone detection work accurately', async () => {
  const {
    formatManeuverDistance,
    projectPointAhead,
    detectOsrmSlowZones,
  } = await import('./routeGeometry.ts');
  const {
    decodeWmoWeatherCode,
    getRoadTravelStatusLabel,
  } = await import('./riskEngine.ts');

  assert.equal(formatManeuverDistance(0.01).short, 'Now');
  assert.equal(formatManeuverDistance(0.15).short, 'In 250 m');
  assert.equal(formatManeuverDistance(1.0).short, 'In 1.6 km');

  const ahead = projectPointAhead(41.0, -87.0, 0, 1.0);
  assert.ok(ahead[0] > 41.01 && Math.abs(ahead[1] - -87.0) < 0.001);

  assert.equal(decodeWmoWeatherCode(95), 'Thunderstorm');
  assert.equal(decodeWmoWeatherCode(45), 'Dense Fog');
  assert.equal(getRoadTravelStatusLabel('No Travel'), 'ROAD CLOSED / DO NOT TRAVEL');

  const coords: [number, number][] = [
    [-87.0, 41.0],
    [-87.0, 41.02],
    [-87.0, 41.04],
    [-87.0, 41.06],
    [-87.0, 41.08],
  ];
  const zones = detectOsrmSlowZones(coords, [20, 6.0, 6.5, 22], 5.5, 0);
  assert.equal(zones.length, 1);
  assert.equal(zones[0].category, 'slow_traffic');
  assert.equal(zones[0].source, 'OSRM');
});

test('continuous drive bearing, clean turn banner trigger, and safest alternative route selection work accurately', async () => {
  const {
    accumulateContinuousBearing,
    shouldExpandTurnBanner,
    findSaferAlternativeRoute,
  } = await import('./routeGeometry.ts');

  assert.equal(accumulateContinuousBearing(350, 10), 370);
  assert.equal(accumulateContinuousBearing(10, 350), -10);

  assert.equal(shouldExpandTurnBanner(4.5, 2, false), false);
  assert.equal(shouldExpandTurnBanner(0.9, 2, false), true);
  assert.equal(shouldExpandTurnBanner(10, 0, false), true);
  assert.equal(shouldExpandTurnBanner(5, 4, true), true);

  const routes = [
    {
      id: 'r1',
      name: 'Route 1',
      summary: {
        maxRiskLevel: 'Severe',
        severeMiles: 25,
        highMiles: 10,
        averageRisk: 3.1,
        durationMinutes: 120,
      },
    },
    {
      id: 'r2',
      name: 'Route 2',
      summary: {
        maxRiskLevel: 'Low',
        severeMiles: 0,
        highMiles: 0,
        averageRisk: 1.0,
        durationMinutes: 138,
      },
    },
  ];
  const suggestion = findSaferAlternativeRoute(routes, 'r1');
  assert.ok(suggestion);
  assert.equal(suggestion.route.id, 'r2');
  assert.equal(findSaferAlternativeRoute(routes, 'r2'), null);
});

test('demo navigation speed helpers advance 1x smoothly without rounding stall and pick tile-safe zoom', async () => {
  const { advanceDemoMile, getDemoCameraZoomForSpeed } = await import(
    './routeGeometry.ts'
  );

  // At 1x (65 mph) over 250ms tick, 0.0045 mi must accumulate cleanly instead of rounding to 0
  let mile = 0;
  for (let i = 0; i < 4; i++) {
    const step = advanceDemoMile(mile, 65, 0.25, 1, 100);
    assert.equal(step.arrived, false);
    assert.ok(step.nextMile > mile);
    mile = step.nextMile;
  }
  assert.ok(Math.abs(mile - 0.018) < 0.001);

  // Arrival clamps cleanly to totalMiles
  const done = advanceDemoMile(99.99, 65, 0.25, 5, 100);
  assert.equal(done.arrived, true);
  assert.equal(done.nextMile, 100);

  // Speed-adaptive zoom keeps street lanes wide & clear at 1x-2x and broader at higher speeds
  assert.equal(getDemoCameraZoomForSpeed(1), 17);
  assert.equal(getDemoCameraZoomForSpeed(2), 17);
  assert.equal(getDemoCameraZoomForSpeed(5), 16);
  assert.equal(getDemoCameraZoomForSpeed(10), 15);
});

test('fast route lookup, smooth heading lerp, and forward road arrows work accurately', async () => {
  const {
    buildFastRoutePath,
    interpolateFastRoutePath,
    lerpContinuousBearing,
    sampleRouteDirectionArrows,
  } = await import('./routeGeometry.ts');

  const path = buildFastRoutePath(
    [
      [41.0, -87.0],
      [41.5, -87.0],
      [42.0, -87.0],
    ],
    69
  );
  const mid = interpolateFastRoutePath(path, 34.5);
  assert.ok(Math.abs(mid.lat - 41.5) < 0.02);
  assert.ok(mid.bearingDeg < 5 || mid.bearingDeg > 355);

  // Smooth wrap-around lerp from 355° toward 5° goes forward (+2° at alpha 0.2 -> 357°)
  const nextHdg = lerpContinuousBearing(355, 5, 0.2);
  assert.ok(Math.abs(nextHdg - 357) < 0.01);

  const arrows = sampleRouteDirectionArrows(path, 0);
  assert.ok(arrows.length >= 15);
  assert.ok(arrows[0].mile > 0 && arrows[0].mile < 0.2);
});

test('upcoming maneuver filtering skips straight segments & passed turns and off-route recovery classifies short road vs U-turn', async () => {
  const {
    isMeaningfulTurnManeuver,
    getUpcomingNavigationStep,
    filterUpcomingMapTurnCallouts,
    selectRejoinTargetPoints,
    classifyRecoveryManeuver,
  } = await import('./routeGeometry.ts');

  assert.equal(isMeaningfulTurnManeuver({ maneuverType: 'depart' }), false);
  assert.equal(isMeaningfulTurnManeuver({ maneuverType: 'new name', maneuverModifier: 'straight' }), false);
  assert.equal(isMeaningfulTurnManeuver({ maneuverType: 'continue' }), false);
  assert.equal(isMeaningfulTurnManeuver({ maneuverType: 'turn', maneuverModifier: 'straight' }), false);
  assert.equal(isMeaningfulTurnManeuver({ maneuverType: 'turn', maneuverModifier: 'right' }), true);
  assert.equal(isMeaningfulTurnManeuver({ maneuverType: 'off ramp', maneuverModifier: 'right' }), true);

  const steps = [
    {
      index: 0,
      instruction: 'Depart on West 24th Street',
      roadName: 'W 24th St',
      maneuverType: 'depart',
      distanceMiles: 0.4,
      durationMinutes: 1,
      startMile: 0,
      endMile: 0.4,
      lat: 41.14,
      lon: -104.82,
    },
    {
      index: 1,
      instruction: 'Turn right onto I-80',
      roadName: 'I-80',
      maneuverType: 'turn',
      maneuverModifier: 'right',
      distanceMiles: 3.0,
      durationMinutes: 4,
      startMile: 0.4,
      endMile: 3.4,
      lat: 41.135,
      lon: -104.815,
    },
    {
      index: 2,
      instruction: 'Continue onto I-80 Business',
      roadName: 'I-80 Bus',
      maneuverType: 'new name',
      maneuverModifier: 'straight',
      distanceMiles: 2.0,
      durationMinutes: 3,
      startMile: 3.4,
      endMile: 5.4,
      lat: 41.135,
      lon: -104.86,
    },
    {
      index: 3,
      instruction: 'Take exit left onto US-30',
      roadName: 'US-30',
      maneuverType: 'off ramp',
      maneuverModifier: 'left',
      distanceMiles: 1.5,
      durationMinutes: 2,
      startMile: 5.4,
      endMile: 6.9,
      lat: 41.14,
      lon: -104.9,
    },
  ];

  // At mile 1.0 (after passing turn right at mile 0.4), must look ahead past straight 'new name' at mile 3.4 to real exit left at mile 5.4
  const upcoming = getUpcomingNavigationStep(steps, 1.0);
  assert.ok(upcoming);
  assert.equal(upcoming.step.index, 3);
  assert.equal(upcoming.step.maneuverModifier, 'left');
  assert.equal(Number(upcoming.distToNext.toFixed(1)), 4.4);

  // On-map callouts must exclude passed turn (0.4) and straight 'new name' (3.4)
  const mapPins = filterUpcomingMapTurnCallouts(steps, 1.0);
  assert.deepEqual(mapPins.map((s) => s.index), [3]);

  const targets = selectRejoinTargetPoints(
    [
      [41.0, -104.8],
      [41.1, -104.8],
      [41.2, -104.8],
    ],
    14,
    2.0
  );
  assert.equal(targets.length, 3);
  assert.ok(targets[0].mile > 2.0);

  const shortCut = classifyRecoveryManeuver(
    [
      {
        index: 0,
        instruction: 'Depart',
        roadName: 'Side St',
        maneuverType: 'depart',
        distanceMiles: 0.2,
        durationMinutes: 0.5,
        startMile: 0,
        endMile: 0.2,
        lat: 41.01,
        lon: -104.81,
      },
      {
        index: 1,
        instruction: 'Turn left onto Main Ave',
        roadName: 'Main Ave',
        maneuverType: 'turn',
        maneuverModifier: 'left',
        distanceMiles: 0.3,
        durationMinutes: 0.8,
        startMile: 0.2,
        endMile: 0.5,
        lat: 41.02,
        lon: -104.8,
      },
    ],
    2.65
  );
  assert.equal(shortCut.mode, 'short_connector');

  const uTurnCase = classifyRecoveryManeuver(
    [
      {
        index: 0,
        instruction: 'Make a U-turn ahead',
        roadName: 'US-30',
        maneuverType: 'turn',
        maneuverModifier: 'uturn',
        distanceMiles: 0.4,
        durationMinutes: 1.0,
        startMile: 0,
        endMile: 0.4,
        lat: 41.01,
        lon: -104.81,
      },
    ],
    2.65
  );
  assert.equal(uTurnCase.mode, 'uturn');
});

test('Douglas-Peucker simplification preserves curves, traffic slices isolate Red/Yellow segments, and dynamic speed reacts to jams/turns/weather', async () => {
  const {
    simplifyRoutePolyline,
    slicePolylineBetweenMiles,
    computeDynamicTruckSpeedMph,
    sampleRouteDirectionArrows,
    buildFastRoutePath,
  } = await import('./routeGeometry.ts');

  // Corner bend must be preserved even when capped
  const bend: [number, number][] = [
    [41.0, -104.0],
    [41.02, -104.0],
    [41.04, -104.0],
    [41.04, -103.96],
    [41.04, -103.92],
  ];
  const simplified = simplifyRoutePolyline(bend, 0.00004, 10);
  assert.ok(simplified.some(([lat, lon]) => Math.abs(lat - 41.04) < 1e-6 && Math.abs(lon + 104.0) < 1e-6));

  // Traffic jam segment slice matches [startMile, endMile] strictly
  const straightPath: [number, number][] = [
    [41.0, -104.0],
    [41.1, -104.0],
    [41.2, -104.0],
  ];
  const jamSlice = slicePolylineBetweenMiles(straightPath, 14, 4, 6);
  assert.ok(jamSlice.length >= 2);
  assert.ok(jamSlice[0][0] > 41.04 && jamSlice[jamSlice.length - 1][0] < 41.12);

  // Dynamic speedometer slows for traffic jam, sharp turns, and severe weather
  const steps = [
    {
      index: 0,
      instruction: 'Continue on I-80',
      roadName: 'I-80',
      maneuverType: 'depart',
      distanceMiles: 10,
      durationMinutes: 9,
      startMile: 0,
      endMile: 10,
      lat: 41.0,
      lon: -104.0,
    },
  ];
  const cruise = computeDynamicTruckSpeedMph({
    currentMile: 3,
    totalMiles: 10,
    steps,
    weatherRiskLevel: 'Low',
  });
  assert.ok(cruise.targetMph >= 60);

  const inJam = computeDynamicTruckSpeedMph({
    currentMile: 5.2,
    totalMiles: 10,
    steps,
    slowZones: [
      {
        id: 'jam-1',
        category: 'slow_traffic',
        severity: 'High',
        title: 'Heavy Jam',
        detail: '11 mph jam',
        lat: 41.05,
        lon: -104.0,
        startMile: 4.5,
        endMile: 6.0,
        speedMph: 11,
        source: 'OSRM',
      },
    ],
  });
  assert.equal(inJam.isTrafficSlowdown, true);
  assert.ok(inJam.targetMph <= 15);

  const inStorm = computeDynamicTruckSpeedMph({
    currentMile: 3,
    totalMiles: 10,
    steps,
    weatherRiskLevel: 'Severe',
  });
  assert.equal(inStorm.isWeatherSlowdown, true);
  assert.ok(inStorm.targetMph <= 30);

  // Branch-identification arrows appear right after upcoming fork/turn
  const fast = buildFastRoutePath(straightPath, 14);
  const arrows = sampleRouteDirectionArrows(fast, 0.5, [
    {
      index: 1,
      instruction: 'Keep right at fork',
      roadName: 'Ramp',
      maneuverType: 'fork',
      maneuverModifier: 'right',
      distanceMiles: 2,
      durationMinutes: 2,
      startMile: 3.0,
      endMile: 5.0,
      lat: 41.04,
      lon: -104.0,
    },
  ]);
  assert.ok(arrows.some((a) => Math.abs(a.mile - 3.02) < 0.03));
});

test('multi-load weather interpolation, road closure/landslide avoidance, and advance forward km guidance work accurately', async () => {
  const {
    interpolateWeatherAtMile,
    attachHazardsToRoute,
    findUpcomingRoadHazardAtMile,
    formatUpcomingGuidanceCopy,
  } = await import('./routeGeometry.ts');
  const { compareRoutesForSafety } = await import('./riskEngine.ts');

  const cps = [
    {
      id: 'c0',
      index: 0,
      mileMarker: 0,
      segmentMiles: 10,
      lat: 41.0,
      lon: -104.0,
      etaIso: '2026-12-11T12:00:00Z',
      weatherAvailable: true,
      weather: { windMph: 20, windGustsMph: 26, rainInHr: 0, snowInHr: 0, tempF: 40, weatherCode: 0, visibilityMiles: 10 },
      risk: evaluateWeatherRisk(20, 0, 0, 15000),
    },
    {
      id: 'c1',
      index: 1,
      mileMarker: 10,
      segmentMiles: 10,
      lat: 41.1,
      lon: -104.0,
      etaIso: '2026-12-11T12:15:00Z',
      weatherAvailable: true,
      weather: { windMph: 48, windGustsMph: 60, rainInHr: 0.3, snowInHr: 1.5, tempF: 30, weatherCode: 73, visibilityMiles: 2 },
      risk: evaluateWeatherRisk(48, 0.3, 1.5, 45000),
    },
  ];

  // At Mile 5 with light load (15k) vs heavy load (45k)
  const lightMid = interpolateWeatherAtMile(cps, 5, 15000);
  const heavyMid = interpolateWeatherAtMile(cps, 5, 45000);
  assert.ok(lightMid && heavyMid);
  assert.equal(lightMid.windMph, 34);
  assert.equal(lightMid.rainInHr, 0.15);
  assert.equal(lightMid.snowInHr, 0.75);
  // Wind 34 < 35, snow 0.75 -> Moderate for both; at Mile 9 (wind ~45.2 mph): 15k is Severe, 45k is No Travel!
  const lightStorm = interpolateWeatherAtMile(cps, 9, 15000);
  const heavyStorm = interpolateWeatherAtMile(cps, 9, 45000);
  assert.equal(lightStorm?.risk.level, 'Severe');
  assert.equal(heavyStorm?.risk.level, 'No Travel');

  // Road closure / landslide snapped onto route & prioritized against open safe route
  const attached = attachHazardsToRoute(
    [
      [41.0, -104.0],
      [41.1, -104.0],
    ],
    7,
    [
      {
        id: 'ls-1',
        category: 'landslide',
        severity: 'No Travel',
        title: 'Landslide Closure',
        detail: 'Road blocked by rockslide',
        lat: 41.05,
        lon: -104.0,
        source: 'OpenStreetMap',
      },
    ],
    'route-1'
  );
  assert.equal(attached.length, 1);
  assert.ok((attached[0].mileMarker ?? 0) > 2.5);
  const upcomingBlock = findUpcomingRoadHazardAtMile(attached, 1.0, 0.3, 15);
  assert.ok(upcomingBlock);
  assert.equal(upcomingBlock.hazard.category, 'landslide');

  // Blocked route loses to open short/safe route
  assert.ok(
    compareRoutesForSafety(
      {
        summary: {
          totalMiles: 100,
          durationMinutes: 100,
          noTravelMiles: 0,
          severeMiles: 0,
          highMiles: 0,
          moderateMiles: 0,
          lowMiles: 100,
          averageRisk: 1,
          maxRiskLevel: 'Low',
          checkpointCount: 4,
          weightEscalatedCount: 0,
          missingWeatherCount: 0,
          blockedHazardCount: 1,
        },
      },
      {
        summary: {
          totalMiles: 112,
          durationMinutes: 115,
          noTravelMiles: 0,
          severeMiles: 0,
          highMiles: 0,
          moderateMiles: 0,
          lowMiles: 112,
          averageRisk: 1,
          maxRiskLevel: 'Low',
          checkpointCount: 4,
          weightEscalatedCount: 0,
          missingWeatherCount: 0,
          blockedHazardCount: 0,
        },
      }
    ) > 0
  );

  // Forward guidance clearly announces km ahead + upcoming turn
  const fwd = formatUpcomingGuidanceCopy(
    {
      step: {
        index: 2,
        instruction: 'Make a U-turn onto US-30',
        roadName: 'US-30',
        maneuverType: 'turn',
        maneuverModifier: 'uturn',
        distanceMiles: 0.4,
        durationMinutes: 1,
        startMile: 5.0,
        endMile: 5.4,
        lat: 41.05,
        lon: -104.0,
      },
      thenStep: null,
      index: 2,
      total: 5,
      distToNext: 4.0,
      distShort: 'In 6.4 km',
    },
    'Route 1'
  );
  assert.equal(fwd.isLongForward, true);
  assert.ok(fwd.primaryDistanceLabel.includes('km'));
  assert.ok(fwd.primaryInstruction.includes('U-turn'));
});

test('sliceFastRoutePathBetweenMiles slices exact endpoints accurately with bounded window', async () => {
  const { buildFastRoutePath, sliceFastRoutePathBetweenMiles } = await import('./routeGeometry.ts');
  const coords: [number, number][] = [
    [40.0, -90.0],
    [40.0, -89.5],
    [40.0, -89.0],
    [40.0, -88.5],
  ];
  const path = buildFastRoutePath(coords, 90);
  const midSlice = sliceFastRoutePathBetweenMiles(path, 15, 75);
  assert.ok(midSlice.length >= 4);
  assert.ok(Math.abs(midSlice[0][1] - -89.75) < 0.01);
  assert.ok(Math.abs(midSlice[midSlice.length - 1][1] - -88.75) < 0.01);

  assert.deepEqual(sliceFastRoutePathBetweenMiles(path, 40, 40), []);
});
