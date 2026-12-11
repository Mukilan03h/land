// Site data for Aadhithya Elite Farm House, traced from the approved layout
// in the brochure (page 4). Coordinates are pixels on that layout drawing:
// +x = east, +y = south. 1 px ≈ 0.88 ft ≈ 0.268 m.
// The first two points of every plot polygon are its road-facing (front) edge.
// Areas are the official figures from the brochure's "Area Details" table.

export const PRICE_PER_SQFT = 2999; // launch price from the brochure (₹/sq.ft)

// Bottom edge of the top (east-west) road, which tilts slightly on the drawing.
const yb = (x) => 357 - 0.054 * (x - 120);
// East boundary of the right-hand column (plots 3–10) flares out to the south.
const rx = (y) => 352 + (y - 440) * 0.046;

export const PLOTS = [
  { id: 1, area: 6892.91, facing: 'North', pts: [[458, yb(458)], [525, yb(525)], [553, 432], [458, 451]] },
  { id: 2, area: 6915.62, facing: 'North', pts: [[357, yb(357)], [458, yb(458)], [458, 451], [357, 470]] },
  { id: 3, area: 4889.21, facing: 'North-West corner', corner: true, pts: [[266, yb(266)], [357, yb(357)], [352, 440], [266, 440]] },
  { id: 4, area: 3628.93, facing: 'West', pts: [[266, 440], [266, 500], [rx(500), 500], [rx(440), 440]] },
  { id: 5, area: 3688.89, facing: 'West', pts: [[266, 500], [266, 558], [rx(558), 558], [rx(500), 500]] },
  { id: 6, area: 3843.15, facing: 'West', pts: [[266, 558], [266, 615], [rx(615), 615], [rx(558), 558]] },
  { id: 7, area: 3761.36, facing: 'West', pts: [[266, 615], [266, 675], [rx(675), 675], [rx(615), 615]] },
  { id: 8, area: 3558.67, facing: 'West', pts: [[266, 675], [266, 730], [rx(730), 730], [rx(675), 675]] },
  { id: 9, area: 3441.72, facing: 'West', pts: [[266, 730], [266, 780], [rx(780), 780], [rx(730), 730]] },
  { id: 10, area: 3619.84, facing: 'West', pts: [[266, 780], [266, 828], [rx(828), 828], [rx(780), 780]] },
  { id: 11, area: 2850.67, facing: 'East', pts: [[222, 880], [222, 930], [100, 930], [102, 880]] },
  { id: 12, area: 3871.47, facing: 'East', pts: [[222, 835], [222, 880], [102, 880], [104, 835]] },
  { id: 13, area: 3892.0, facing: 'East', pts: [[222, 790], [222, 835], [104, 835], [105, 790]] },
  { id: 14, area: 4086.13, facing: 'East', pts: [[222, 740], [222, 790], [105, 790], [106, 740]] },
  { id: 15, area: 4448.12, facing: 'East', pts: [[222, 680], [222, 740], [106, 740], [108, 680]] },
  { id: 16, area: 4862.54, facing: 'East', pts: [[222, 615], [222, 680], [108, 680], [108, 615]] },
  { id: 17, area: 4920.16, facing: 'East', pts: [[222, 550], [222, 615], [108, 615], [108, 550]] },
  { id: 18, area: 4727.27, facing: 'East', pts: [[222, 487], [222, 550], [108, 550], [108, 500], [118, 487]] },
  { id: 19, area: 4162.51, facing: 'East', pts: [[222, 425], [222, 487], [118, 487], [135, 470], [135, 425]] },
  { id: 20, area: 4377.41, facing: 'North-East corner', corner: true, pts: [[222, yb(222)], [222, 425], [135, 425], [135, yb(135)]] },
];

const yt = (x) => yb(x) - 36; // top edge of the north road

export const SITE = {
  roads: [
    // 9.80 m road along the north edge
    [[116, yt(116)], [526, yt(526)], [530, yb(530) + 1], [116, yb(116) + 1]],
    // 9.80 m road running north–south between the two rows of plots
    [[224, yb(224)], [264, yb(264)], [264, 830], [292, 832], [292, 1078], [224, 1078]],
    // approach road outside the gate
    [[224, 1078], [292, 1078], [292, 1190], [224, 1190]],
  ],
  // kerbs and painted edge lines (polylines)
  kerbs: [
    [[116, yt(116)], [526, yt(526)]],
    [[116, yb(116)], [224, yb(224)]],
    [[264, yb(264)], [530, yb(530)]],
    [[224, yb(224)], [224, 1190]],
    [[264, yb(264)], [264, 830], [292, 832], [292, 1190]],
  ],
  park: [[100, 938], [220, 938], [220, 1068], [180, 1060], [95, 1031]],
  // 12 ft compound wall, from the west gate post round to the east gate post
  wall: [
    [222, 1078], [180, 1066], [92, 1036], [98, 934], [102, 490], [128, 470],
    [128, 358], [112, 358], [112, yt(112) - 2], [526, yt(526) - 2], [560, 434], [376, 476], [376, 834], [296, 836], [294, 1078],
  ],
  gate: [[224, 1078], [292, 1078]],
};

export const PX_TO_M = 0.268;
export const CENTER = [330, 640];
