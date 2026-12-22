cmake_minimum_required(VERSION 3.18.1)
project("jojopdf_sysfont" LANGUAGES CXX)

add_library(
  jojopdf_sysfont
  SHARED
  jojo_pdf_sysfont.cpp
)

target_link_options(
  jojopdf_sysfont
  PRIVATE
  "-Wl,-z,max-page-size=16384"
)

find_library(log-lib log)

target_link_libraries(
  jojopdf_sysfont
  ${log-lib}
  dl
)
