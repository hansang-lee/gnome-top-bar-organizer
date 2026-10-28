"use strict";

import St from "gi://St"
import type Gio from "gi://Gio"

import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as Panel from "resource:///org/gnome/shell/ui/panel.js";
import { Extension } from "resource:///org/gnome/shell/extensions/extension.js";

import BoxOrderManager from "./extensionModules/BoxOrderManager.js";
import type { Box } from "./extensionModules/BoxOrderManager.js";

export interface CustomPanel extends Panel.Panel {
    _leftBox: St.BoxLayout;
    _centerBox: St.BoxLayout;
    _rightBox: St.BoxLayout;
}

export default class TopBarOrganizerExtension extends Extension {
    _settings!: Gio.Settings;
    _boxOrderManager!: BoxOrderManager;
    _settingsHandlerIds!: number[];

    enable(): void {
        this._settings = this.getSettings();

        this._boxOrderManager = new BoxOrderManager({}, this._settings);

        /// Stuff to do on startup(extension enable).
        // Initially handle new top bar items and order top bar boxes.
        this.#handleNewItemsAndOrderTopBar();

        // Overwrite the `Panel._addToPanelBox` method with one handling new
        // items.
        this.#overwritePanelAddToPanelBox();
        // Handle AppIndicators getting ready, to handle new AppIndicator items.
        this._boxOrderManager.connect("appIndicatorReady", () => {
            this.#handleNewItemsAndOrderTopBar();
        });

        // Handle changes of settings.
        this._settingsHandlerIds = [];
        const addSettingsChangeHandler = (settingsName: string) => {
            const handlerId = this._settings.connect(`changed::${settingsName}`, () => {
                this.#handleNewItemsAndOrderTopBar();
            });
            this._settingsHandlerIds.push(handlerId);
        };
        addSettingsChangeHandler("left-box-order");
        addSettingsChangeHandler("center-box-order");
        addSettingsChangeHandler("right-box-order");
        addSettingsChangeHandler("hide");
        addSettingsChangeHandler("show");
    }

    disable(): void {
        // Revert the overwrite of `Panel._addToPanelBox`.
        // @ts-ignore
        Panel.Panel.prototype._addToPanelBox = Panel.Panel.prototype._originalAddToPanelBox;
        // Set `Panel._originalAddToPanelBox` to `undefined`.
        // @ts-ignore
        Panel.Panel.prototype._originalAddToPanelBox = undefined;

        // Disconnect signals.
        for (const handlerId of this._settingsHandlerIds) {
            this._settings.disconnect(handlerId);
        }
        this._boxOrderManager.disconnectSignals();

        // @ts-ignore
        this._settings = null;
        // @ts-ignore
        this._boxOrderManager = null;
    }

    ////////////////////////////////////////////////////////////////////////////
    /// Methods used on extension enable.                                    ///
    ////////////////////////////////////////////////////////////////////////////

    /**
     * Overwrite `Panel._addToPanelBox` with a custom method, which simply calls
     * the original one and handles new items and orders the top bar afterwards.
     */
    #overwritePanelAddToPanelBox(): void {
        // Add the original `Panel._addToPanelBox` method as
        // `Panel._originalAddToPanelBox`.
        // @ts-ignore
        Panel.Panel.prototype._originalAddToPanelBox = Panel.Panel.prototype._addToPanelBox;

        const handleNewItemsAndOrderTopBar = () => {
            this.#handleNewItemsAndOrderTopBar();
        };

        // Overwrite `Panel._addToPanelBox`.
        Panel.Panel.prototype._addToPanelBox = function(role, indicator, position, box) {
            // Simply call the original `_addToPanelBox` and order the top bar
            // and handle new items afterwards.
            // @ts-ignore
            this._originalAddToPanelBox(role, indicator, position, box);
            handleNewItemsAndOrderTopBar();
        };
    }

    ////////////////////////////////////////////////////////////////////////////
    /// Helper methods holding logic needed by other methods.                ///
    ////////////////////////////////////////////////////////////////////////////

    /**
     * This method orders the top bar items of the specified box according to
     * the configured box orders.
     * @param {Box} box - The box to order.
     */
    #orderTopBarItems(box: Box): void {
        // Only run, when the session mode is "user" or the parent session mode
        // is "user".
        if(Main.sessionMode.currentMode !== "user" && Main.sessionMode.parentMode !== "user") {
            return;
        }

        // Get the valid box order.
        const validBoxOrder = this._boxOrderManager.getValidBoxOrder(box);

        // Get the relevant box of `Main.panel`.
        let panelBox = (Main.panel as CustomPanel)[`_${box}Box`];

        /// Go through the items of the validBoxOrder and order the GNOME Shell
        /// top bar box accordingly.
        const indicatorContainers: St.Bin[] = [];
        for (const item of validBoxOrder) {
            // Get the indicator container associated with the current role.
            const associatedIndicatorContainer = (Main.panel.statusArea as any)[item.role]?.container;
            if (!(associatedIndicatorContainer instanceof St.Bin)) {
                // TODO: maybe add logging
                continue;
            }

            indicatorContainers.push(associatedIndicatorContainer);

            // Save whether or not the indicator container is visible.
            const isVisible = associatedIndicatorContainer.visible;

            // Only remove the indicator container from its current parent if
            // it actually changes boxes. `remove_child()` stops all running
            // transitions on the removed actor and its children (the default
            // remove-child flags include `REMOVE_CHILD_STOP_TRANSITIONS`).
            // Detaching e.g. the "activities" indicator container while GNOME
            // Shell animates in a new workspace dot stops that animation,
            // leaving the dot invisible or incorrectly sized until the next
            // workspace change.
            if (associatedIndicatorContainer.get_parent() !== panelBox) {
                const parent = associatedIndicatorContainer.get_parent();
                parent?.remove_child(associatedIndicatorContainer);
                panelBox.insert_child_at_index(associatedIndicatorContainer, -1);
            }

            // Hide the indicator container...
            // - ...if it wasn't visible before and the hide property of the
            //   item is "default".
            // - if the hide property of the item is "hide".
            // In all other cases have the item show.
            // An e.g. screen recording indicator still wouldn't show tho, since
            // this here acts on the indicator container, but a screen recording
            // indicator is hidden on the indicator level.
            if ((!isVisible && item.hide === "default") ||
                item.hide === "hide") {
                associatedIndicatorContainer.hide();
            }
        }

        // Order the indicator containers by changing their indexes in place.
        // `set_child_at_index()` is logically equivalent to removing and
        // re-inserting an actor, but unlike `remove_child()` it does not change
        // the actor's state or stop its transitions.
        //
        // For the right box, the first indicator container has to be placed at
        // the beginning of the block of accounted-for indicator containers at
        // the end of the box. This way unaccounted-for indicator containers
        // (e.g. not yet ready app indicators) will be at the left, which is
        // preferred, since the box is logically right-to-left. For the left and
        // center box, the block starts at index 0.
        const firstIndex = box === "right"
            ? panelBox.get_n_children() - indicatorContainers.length
            : 0;
        for (let i = 0; i < indicatorContainers.length; i++) {
            panelBox.set_child_at_index(indicatorContainers[i], firstIndex + i);
        }
        // To handle the case, where the box order got set to a permutation
        // of an outdated box order, it would be wise, if the caller updated the
        // box order now to include the items present in the top bar.
    }

    /**
     * This method handles all new items currently present in the top bar and
     * orders the items of all top bar boxes.
     */
    #handleNewItemsAndOrderTopBar(): void {
        // Only run, when the session mode is "user" or the parent session mode
        // is "user".
        if(Main.sessionMode.currentMode !== "user" && Main.sessionMode.parentMode !== "user") {
            return;
        }

        this._boxOrderManager.saveNewTopBarItems();
        this.#orderTopBarItems("left");
        this.#orderTopBarItems("center");
        this.#orderTopBarItems("right");
        // In `this.#orderTopBarItems` it says to update the box orders to
        // include potentially new items, since the ordering might have been
        // based on an outdated box order. However, since we already handle new
        // top bar items at the beginning of this method, this isn't a concern.
    }
}
