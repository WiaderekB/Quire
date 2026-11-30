import bookOpen from "heroicons/24/outline/book-open.svg?raw";
import check from "heroicons/16/solid/check.svg?raw";
import chevronDown from "heroicons/16/solid/chevron-down.svg?raw";
import chevronLeft from "heroicons/16/solid/chevron-left.svg?raw";
import chevronRight from "heroicons/16/solid/chevron-right.svg?raw";
import chevronUp from "heroicons/16/solid/chevron-up.svg?raw";
import circleAlert from "heroicons/24/outline/exclamation-circle.svg?raw";
import cloud from "heroicons/24/outline/cloud.svg?raw";
import cloudCheck from "heroicons/24/outline/cloud-arrow-up.svg?raw";
import columns2 from "heroicons/24/outline/view-columns.svg?raw";
import crosshair from "heroicons/24/outline/viewfinder-circle.svg?raw";
import download from "heroicons/24/outline/arrow-down-tray.svg?raw";
import externalLink from "heroicons/24/outline/arrow-top-right-on-square.svg?raw";
import file from "heroicons/24/outline/document.svg?raw";
import fileCode from "heroicons/24/outline/code-bracket-square.svg?raw";
import fileImage from "heroicons/24/outline/photo.svg?raw";
import filePdf from "heroicons/24/outline/document-magnifying-glass.svg?raw";
import fileText from "heroicons/24/outline/document-text.svg?raw";
import files from "heroicons/24/outline/document-duplicate.svg?raw";
import folder from "heroicons/24/outline/folder.svg?raw";
import folderOpen from "heroicons/24/outline/folder-open.svg?raw";
import folderPlus from "heroicons/24/outline/folder-plus.svg?raw";
import list from "heroicons/24/outline/list-bullet.svg?raw";
import minus from "heroicons/16/solid/minus.svg?raw";
import panelLeft from "heroicons/24/outline/rectangle-group.svg?raw";
import pin from "heroicons/16/solid/bookmark.svg?raw";
import play from "heroicons/16/solid/play.svg?raw";
import plus from "heroicons/16/solid/plus.svg?raw";
import refresh from "heroicons/24/outline/arrow-path.svg?raw";
import rows2 from "heroicons/24/outline/bars-2.svg?raw";
import scan from "heroicons/24/outline/arrows-pointing-out.svg?raw";
import search from "heroicons/24/outline/magnifying-glass.svg?raw";
import settings from "heroicons/24/outline/adjustments-horizontal.svg?raw";
import gear from "heroicons/24/outline/cog-6-tooth.svg?raw";
import format from "heroicons/24/outline/bars-3-bottom-left.svg?raw";
import structure from "heroicons/24/outline/code-bracket.svg?raw";
import stack from "heroicons/24/outline/square-3-stack-3d.svg?raw";
import terminal from "heroicons/24/outline/command-line.svg?raw";
import triangleAlert from "heroicons/24/outline/exclamation-triangle.svg?raw";
import upload from "heroicons/24/outline/arrow-up-tray.svg?raw";
import x from "heroicons/16/solid/x-mark.svg?raw";
import clock from "heroicons/24/outline/clock.svg?raw";
import desktop from "heroicons/24/outline/computer-desktop.svg?raw";
import grid from "heroicons/24/outline/squares-2x2.svg?raw";
import more from "heroicons/24/outline/ellipsis-horizontal.svg?raw";
import pencil from "heroicons/24/outline/pencil-square.svg?raw";
import share from "heroicons/24/outline/user-plus.svg?raw";
import star from "heroicons/24/outline/star.svg?raw";
import starred from "heroicons/24/solid/star.svg?raw";
import trash from "heroicons/24/outline/trash.svg?raw";
import users from "heroicons/24/outline/user-group.svg?raw";
import move from "heroicons/24/outline/arrow-right-circle.svg?raw";
import sort from "heroicons/24/outline/arrows-up-down.svg?raw";
import logout from "heroicons/24/outline/arrow-right-start-on-rectangle.svg?raw";

const icons = {
  bookOpen, check, chevronDown, chevronLeft, chevronRight, chevronUp, circleAlert, cloud, cloudCheck, columns2, crosshair,
  download, externalLink, file, fileCode, fileImage, filePdf, fileText, files, folder, folderOpen, folderPlus, format,
  gear, list, minus, panelLeft, pin, play, plus, refresh, rows2, scan, search, settings, stack,
  structure, terminal, triangleAlert, upload, x,
  clock, desktop, grid, more, pencil, share, star, starred, trash, users, move, sort, logout,
};
export type Icon = keyof typeof icons;
export const icon = (name: Icon) => icons[name].replace("<svg", '<svg focusable="false"');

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
