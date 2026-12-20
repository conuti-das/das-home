import { registerPopup } from "./PopupRegistry";
import { WeatherPopupV2 } from "./WeatherPopupV2";
import { TrashPopup } from "./TrashPopup";
import { AreaPopup } from "./AreaPopup";
import { LightsPopup } from "./LightsPopup";
import { MediaPlayerPopup } from "./MediaPlayerPopup";
import { VehiclePopup } from "./VehiclePopup";
import { SonosGroupPopup } from "./SonosGroupPopup";
import { CalendarPopup } from "./CalendarPopup";
import { AreaPopupV2 } from "./AreaPopupV2";
import { BadgeEditorPopup } from "./BadgeEditorPopup";
import { EntityDetailPopup } from "./EntityDetailPopup";

registerPopup("weather", WeatherPopupV2);
registerPopup("trash", TrashPopup);
registerPopup("calendar", CalendarPopup);
registerPopup("area", AreaPopup);
registerPopup("area-v2", AreaPopupV2);
registerPopup("lights", LightsPopup);
registerPopup("entity-detail", EntityDetailPopup);
// Legacy ids: light/climate detail are sections of the unified popup now.
registerPopup("light-detail", EntityDetailPopup);
registerPopup("media-detail", MediaPlayerPopup);
registerPopup("vehicle-detail", VehiclePopup);
registerPopup("sonos-group", SonosGroupPopup);
registerPopup("badge-editor", BadgeEditorPopup);
registerPopup("climate-detail", EntityDetailPopup);

export { getPopupComponent } from "./PopupRegistry";
export type { PopupProps } from "./PopupRegistry";
