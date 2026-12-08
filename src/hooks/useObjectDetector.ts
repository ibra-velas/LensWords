import { useCallback, useEffect, useState } from 'react';
import * as tf from '@tensorflow/tfjs';
import * as cocoSsd from '@tensorflow-models/coco-ssd';
import type { DetectedObject } from '../types/vocab';

type DetectorStatus = 'idle' | 'loading' | 'ready' | 'error';

let sharedModelPromise: Promise<cocoSsd.ObjectDetection> | null = null;
let sharedModelInstance: cocoSsd.ObjectDetection | null = null;

async function loadSharedModel(): Promise<cocoSsd.ObjectDetection> {
  if (sharedModelInstance) return sharedModelInstance;
  if (!sharedModelPromise) {
    sharedModelPromise = (async () => {
      await tf.ready();
      const model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
      sharedModelInstance = model;
      return model;
    })();
  }
  return sharedModelPromise;
}

export function useObjectDetector() {
  const [status, setStatus] = useState<DetectorStatus>(
    sharedModelInstance ? 'ready' : 'loading'
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (sharedModelInstance) {
      setStatus('ready');
      return;
    }

    setStatus('loading');
    loadSharedModel()
      .then(() => {
        if (active) {
          setStatus('ready');
          setError(null);
        }
      })
      .catch((err) => {
        console.error('Failed to load COCO-SSD model:', err);
        sharedModelPromise = null;
        if (active) {
          setStatus('error');
          setError(
            'Could not load the on-device object detection model. Connect once to cache it for offline use.'
          );
        }
      });

    return () => {
      active = false;
    };
  }, []);

  const detect = useCallback(
    async (
      source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
      minScore = 0.5
    ): Promise<DetectedObject[]> => {
      const model = sharedModelInstance ?? (await loadSharedModel());
      const predictions = await model.detect(source, 12, minScore);
      return predictions
        .filter((p) => p.score >= minScore)
        .map((p, idx) => ({
          id: `${p.class}-${idx}-${Math.round(p.bbox[0])}-${Math.round(p.bbox[1])}`,
          label: p.class,
          score: p.score,
          bbox: [p.bbox[0], p.bbox[1], p.bbox[2], p.bbox[3]],
        }));
    },
    []
  );

  const retry = useCallback(() => {
    sharedModelPromise = null;
    sharedModelInstance = null;
    setError(null);
    setStatus('loading');
    loadSharedModel()
      .then(() => setStatus('ready'))
      .catch((err) => {
        console.error(err);
        sharedModelPromise = null;
        setStatus('error');
        setError('Still unable to load the model. Check your network connection and try again.');
      });
  }, []);

  return { status, error, detect, retry };
}
