export interface Point {
  x: number; // 0 to 1 normalized coordinate
  y: number; // 0 to 1 normalized coordinate
}

export interface Stroke {
  id: string;
  points: Point[];
  color: string;
  thickness: number;
}

export type GestureType = 'DRAW' | 'ERASE' | 'PAUSE' | 'HOVER' | 'NONE';

export interface HandTrackerState {
  detected: boolean;
  activeGesture: GestureType;
  x: number; // Normalized index finger tip X
  y: number; // Normalized index finger tip Y
}
