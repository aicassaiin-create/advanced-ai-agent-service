// Walk-forward fold construction with purging + embargo.
// A train sample at index i has a label that reads candles up to i+horizon.
// To prevent label leakage into the test period, train indices must satisfy
// i + horizon < testStart (embargo gap of `horizon` samples before each test block).

export function makeWalkForwardFolds(indices, { folds = 5, horizon = 12, initialTrainFrac = 0.4 } = {}) {
  const sorted = [...indices].sort((a, b) => a - b);
  const n = sorted.length;
  const initialTrain = Math.floor(n * initialTrainFrac);
  const testBlock = Math.floor((n - initialTrain) / folds);
  const out = [];
  for (let f = 0; f < folds; f++) {
    const testStartPos = initialTrain + f * testBlock;
    const testEndPos = f === folds - 1 ? n : testStartPos + testBlock;
    const testIdx = sorted.slice(testStartPos, testEndPos);
    if (testIdx.length === 0) continue;
    const testStart = testIdx[0];
    // Purged + embargoed train: label window must end before test starts.
    const trainIdx = sorted.slice(0, testStartPos).filter((i) => i + horizon < testStart);
    out.push({ fold: f, trainIdx, testIdx, testStart, testEnd: testIdx[testIdx.length - 1] });
  }
  return out;
}

// Expanding inner folds inside a train period, for out-of-fold (OOF)
// predictions used in hyperparameter tuning + calibration. Same embargo rule.
export function makeInnerFolds(trainIdx, { blocks = 3, horizon = 12, initialFrac = 0.4 } = {}) {
  const sorted = [...trainIdx].sort((a, b) => a - b);
  const n = sorted.length;
  const initial = Math.floor(n * initialFrac);
  const block = Math.floor((n - initial) / blocks);
  const out = [];
  for (let b = 0; b < blocks; b++) {
    const startPos = initial + b * block;
    const endPos = b === blocks - 1 ? n : startPos + block;
    const valIdx = sorted.slice(startPos, endPos);
    if (valIdx.length === 0) continue;
    const valStart = valIdx[0];
    const fitIdx = sorted.slice(0, startPos).filter((i) => i + horizon < valStart);
    out.push({ fitIdx, valIdx });
  }
  return out;
}
