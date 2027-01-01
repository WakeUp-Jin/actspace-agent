export type OpenFileLink<T = string> = (file: T, line?: number, keep?: boolean) => void;

/** 双击的第二次 click 让支持临时预览的宿主保留文件。键盘打开和单击沿用原调用。 */
export function fileClick<T>(open: OpenFileLink<T>, file: T, line?: number) {
  return (event?: { detail: number }) => {
    if (event?.detail === 2) open(file, line, true);
    else if (line !== undefined) open(file, line);
    else open(file);
  };
}
