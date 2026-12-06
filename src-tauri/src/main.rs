// Windows'ta release derlemesinde konsol penceresi açılmasın
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tuffstream_desktop_lib::run()
}
