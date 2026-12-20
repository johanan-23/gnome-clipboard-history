# GTK4 window with one entry; logs "<monotonic us> <text>" on every change.
import sys, time
import gi
gi.require_version('Gtk', '4.0')
from gi.repository import Gtk

out = open(sys.argv[1], 'a', buffering=1)

def activate(app):
    win = Gtk.ApplicationWindow(application=app, title='ime-client')
    entry = Gtk.Entry()
    entry.connect('changed', lambda e: out.write(f'{time.monotonic_ns() // 1000} {e.get_text()}\n'))
    win.set_child(entry)
    win.present()
    entry.grab_focus()

app = Gtk.Application(application_id='test.ImeClient')
app.connect('activate', activate)
app.run([])
