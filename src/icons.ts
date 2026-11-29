import bookOpen from "@phosphor-icons/core/assets/regular/book-open-text.svg?raw";
import check from "@phosphor-icons/core/assets/bold/check-bold.svg?raw";
import chevronDown from "@phosphor-icons/core/assets/bold/caret-down-bold.svg?raw";
import chevronLeft from "@phosphor-icons/core/assets/bold/caret-left-bold.svg?raw";
import chevronRight from "@phosphor-icons/core/assets/bold/caret-right-bold.svg?raw";
import chevronUp from "@phosphor-icons/core/assets/bold/caret-up-bold.svg?raw";
import circleAlert from "@phosphor-icons/core/assets/regular/warning-circle.svg?raw";
import cloud from "@phosphor-icons/core/assets/regular/cloud.svg?raw";
import cloudCheck from "@phosphor-icons/core/assets/regular/cloud-check.svg?raw";
import columns2 from "@phosphor-icons/core/assets/regular/square-split-vertical.svg?raw";
import crosshair from "@phosphor-icons/core/assets/regular/target.svg?raw";
import download from "@phosphor-icons/core/assets/regular/download-simple.svg?raw";
import externalLink from "@phosphor-icons/core/assets/regular/arrow-square-out.svg?raw";
import file from "@phosphor-icons/core/assets/regular/file.svg?raw";
import fileCode from "@phosphor-icons/core/assets/regular/file-code.svg?raw";
import fileImage from "@phosphor-icons/core/assets/regular/file-image.svg?raw";
import filePdf from "@phosphor-icons/core/assets/regular/file-pdf.svg?raw";
import fileText from "@phosphor-icons/core/assets/regular/file-text.svg?raw";
import files from "@phosphor-icons/core/assets/regular/files.svg?raw";
import folder from "@phosphor-icons/core/assets/regular/folder-simple.svg?raw";
import folderOpen from "@phosphor-icons/core/assets/regular/folder-open.svg?raw";
import folderPlus from "@phosphor-icons/core/assets/regular/folder-simple-plus.svg?raw";
import list from "@phosphor-icons/core/assets/regular/list-dashes.svg?raw";
import minus from "@phosphor-icons/core/assets/regular/minus.svg?raw";
import panelLeft from "@phosphor-icons/core/assets/regular/sidebar-simple.svg?raw";
import pin from "@phosphor-icons/core/assets/fill/push-pin-simple-fill.svg?raw";
import play from "@phosphor-icons/core/assets/fill/play-fill.svg?raw";
import plus from "@phosphor-icons/core/assets/bold/plus-bold.svg?raw";
import refresh from "@phosphor-icons/core/assets/regular/arrows-clockwise.svg?raw";
import rows2 from "@phosphor-icons/core/assets/regular/square-split-horizontal.svg?raw";
import scan from "@phosphor-icons/core/assets/regular/corners-out.svg?raw";
import search from "@phosphor-icons/core/assets/regular/magnifying-glass.svg?raw";
import settings from "@phosphor-icons/core/assets/regular/sliders-horizontal.svg?raw";
import gear from "@phosphor-icons/core/assets/regular/gear-six.svg?raw";
import format from "@phosphor-icons/core/assets/regular/text-indent.svg?raw";
import structure from "@phosphor-icons/core/assets/regular/brackets-curly.svg?raw";
import stack from "@phosphor-icons/core/assets/bold/stack-simple-bold.svg?raw";
import terminal from "@phosphor-icons/core/assets/regular/terminal-window.svg?raw";
import triangleAlert from "@phosphor-icons/core/assets/regular/warning.svg?raw";
import upload from "@phosphor-icons/core/assets/regular/upload-simple.svg?raw";
import x from "@phosphor-icons/core/assets/bold/x-bold.svg?raw";

const icons = {
  bookOpen, check, chevronDown, chevronLeft, chevronRight, chevronUp, circleAlert, cloud, cloudCheck, columns2, crosshair,
  download, externalLink, file, fileCode, fileImage, filePdf, fileText, files, folder, folderOpen, folderPlus, format,
  gear, list, minus, panelLeft, pin, play, plus, refresh, rows2, scan, search, settings, stack,
  structure, terminal, triangleAlert, upload, x,
};
export type Icon = keyof typeof icons;
export const icon = (name: Icon) => icons[name].replace("<svg", '<svg aria-hidden="true" focusable="false"');

export function iconButton(name: Icon, label: string, id?: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-button";
  if (id) button.id = id;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = icon(name);
  return button;
}
