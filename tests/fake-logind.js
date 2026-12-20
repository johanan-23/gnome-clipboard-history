// Minimal org.freedesktop.login1 for the GNOME Shell 50 test container, which has
// no systemd. Shell 50 aborts at startup if it cannot create a logind proxy.
// Run with: gjs -m tests/fake-logind.js (as root, on the system bus).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MANAGER = `<node><interface name="org.freedesktop.login1.Manager">
  <method name="GetSession"><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
  <method name="GetSessionByPID"><arg type="u" direction="in"/><arg type="o" direction="out"/></method>
  <method name="GetUser"><arg type="u" direction="in"/><arg type="o" direction="out"/></method>
  <method name="ListSessions"><arg type="a(susso)" direction="out"/></method>
  <method name="CanSuspend"><arg type="s" direction="out"/></method>
  <method name="CanReboot"><arg type="s" direction="out"/></method>
  <method name="CanPowerOff"><arg type="s" direction="out"/></method>
  <method name="CanRebootToBootLoaderMenu"><arg type="s" direction="out"/></method>
  <method name="Inhibit"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="h" direction="out"/></method>
  <signal name="PrepareForSleep"><arg type="b"/></signal>
  <signal name="PrepareForShutdown"><arg type="b"/></signal>
  <property name="PreparingForSleep" type="b" access="read"/>
</interface></node>`;
const SESSION = `<node><interface name="org.freedesktop.login1.Session">
  <property name="Id" type="s" access="read"/>
  <property name="Active" type="b" access="read"/>
  <property name="Remote" type="b" access="read"/>
  <property name="Class" type="s" access="read"/>
  <property name="Type" type="s" access="read"/>
  <property name="State" type="s" access="read"/>
  <property name="LockedHint" type="b" access="read"/>
  <signal name="Lock"/>
  <signal name="Unlock"/>
  <method name="SetLockedHint"><arg type="b" direction="in"/></method>
</interface></node>`;
const SESSION_PATH = '/org/freedesktop/login1/session/c1';

const loop = new GLib.MainLoop(null, false);
const bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, null);

const manager = Gio.DBusExportedObject.wrapJSObject(MANAGER, {
    GetSession: () => SESSION_PATH,
    GetSessionByPID: () => SESSION_PATH,
    GetUser: () => '/org/freedesktop/login1/user/_0',
    ListSessions: () => [['c1', 0, 'root', 'seat0', SESSION_PATH]],
    CanSuspend: () => 'na',
    CanReboot: () => 'na',
    CanPowerOff: () => 'na',
    CanRebootToBootLoaderMenu: () => 'na',
    InhibitAsync: (_params, invocation) => invocation.return_dbus_error('org.freedesktop.DBus.Error.NotSupported', 'no'),
    PreparingForSleep: false,
});
manager.export(bus, '/org/freedesktop/login1');

const session = Gio.DBusExportedObject.wrapJSObject(SESSION, {
    Id: 'c1', Active: true, Remote: false, Class: 'user', Type: 'wayland', State: 'active', LockedHint: false,
    SetLockedHint: () => {},
});
session.export(bus, SESSION_PATH);
session.export(bus, '/org/freedesktop/login1/session/auto');

Gio.bus_own_name_on_connection(bus, 'org.freedesktop.login1', Gio.BusNameOwnerFlags.NONE,
    () => print('fake-logind: ready'), () => {
        print('fake-logind: could not own name');
        loop.quit();
    });
loop.run();
