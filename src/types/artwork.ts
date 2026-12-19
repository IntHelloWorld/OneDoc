/** Closed paragraph geometry. No file handles, media paths or native payloads. */
export interface WrapShape {
  xEmu: number;
  yEmu: number;
  widthEmu: number;
  heightEmu: number;
  zIndex: number;
}

export type ParagraphArtwork =
  | { kind: "wrap"; shapes: WrapShape[] }
  | {
      kind: "inline";
      widthEmu: number;
      heightEmu: number;
      display: DrawingDisplay;
    };

export interface DrawingDisplay {
  width: number;
  height: number;
  unitsPerInch: number;
  commands: DrawingCommand[];
}

export type DrawingPoint = [x: number, y: number];
export type DrawingRect = [left: number, top: number, right: number, bottom: number];

export type DrawingCommand =
  | {
      op: "font";
      face: "simsun" | "times" | "system";
      height: number;
      width: number;
      weight: 400 | 700;
      charset: 0 | 134;
      outPrecision: 1 | 4;
      clipPrecision: 0 | 2 | 64;
      quality: 0 | 2;
      pitch: 2 | 18 | 34;
    }
  | { op: "pen"; invisible: boolean; width: number; color: number }
  | { op: "brush"; invisible: boolean; color: number }
  | { op: "pattern"; whiteFirst: boolean; rows: number[] }
  | { op: "select" | "delete"; slot: number }
  | { op: "save" | "restore" }
  | { op: "clip"; rect: DrawingRect }
  | { op: "backgroundMode" | "fillMode"; value: 1 | 2 }
  | { op: "stretchMode"; value: 1 | 4 }
  | { op: "backgroundColor" | "textColor"; color: number }
  | { op: "polygon" | "polyline"; points: DrawingPoint[] }
  | { op: "polygons"; paths: DrawingPoint[][] }
  | { op: "rectangle" | "patternFill"; rect: DrawingRect }
  | {
      op: "label";
      x: number;
      y: number;
      rect: DrawingRect;
      text: string;
      /** One positive advance per Unicode character, including spaces. */
      advances: number[];
    };
