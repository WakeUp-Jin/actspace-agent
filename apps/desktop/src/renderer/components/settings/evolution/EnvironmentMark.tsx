import type { EvaluationPlace } from "@actspace/shared";
import dockerMark from "../../../assets/environment-marks/docker.svg";
import modalMark from "../../../assets/environment-marks/modal.svg";
import daytonaMark from "../../../assets/environment-marks/daytona.svg";

const MARKS: Readonly<Record<EvaluationPlace, string>> = { local: dockerMark, modal: modalMark, daytona: daytonaMark };

/** 三家的官方标志图块（出处见 `assets/environment-marks/README.md`）：自带底色，不随主题换色。 */
export function EnvironmentMark({ place, size = 32 }: { place: EvaluationPlace; size?: 24 | 32 }) {
  return <img src={MARKS[place]} alt="" width={size} height={size} draggable={false} className="shrink-0" data-mark={place} />;
}
