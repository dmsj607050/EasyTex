%% eastexconf.cls — EasyTex V0.4 minimal conference-paper class (own fixture).
%% A realistic small conference layout: two-column body, full-width title /
%% author / abstract block, times-like font, compact section headings and
%% "Fig. N:" figure captions. No third-party conference class is bundled.
\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{eastexconf}[2026/12/15 v1.0 EasyTex minimal conference class]

\LoadClass[10pt,twocolumn,letterpaper]{article}

\RequirePackage[margin=0.72in,columnsep=0.25in]{geometry}
\RequirePackage{times}
\RequirePackage{graphicx}
\RequirePackage{booktabs}
\RequirePackage{amsmath,amssymb}

\setlength{\parindent}{1em}
\setlength{\parskip}{0pt}
\setlength{\textfloatsep}{12pt plus 2pt minus 2pt}
\setlength{\floatsep}{10pt plus 2pt minus 2pt}

% Conference-style caption labels: "Fig. 1: ..." for figures, "Table 1: ..." for tables.
\renewcommand{\figurename}{Fig.}
\renewcommand{\tablename}{Table}
\renewcommand{\refname}{References}

\makeatletter

% Full-width title / author block, intended to be used inside \twocolumn[...].
\newcommand{\eastexmaketitle}{%
  \begin{center}
    {\LARGE\bfseries \@title\par}
    \vspace{0.65em}
    {\normalsize \@author\par}
    \vspace{0.3em}
    {\small\itshape \@date\par}
  \end{center}
  \vspace{0.15em}
}

% Full-width abstract block (use inside the \twocolumn[...] title material).
\newenvironment{eastexabstract}{%
  \vspace{0.3em}%
  \begin{center}%
    \begin{minipage}{0.9\textwidth}%
      \small
      \textbf{Abstract.}\hspace{0.35em}\ignorespaces
}{%
    \end{minipage}%
  \end{center}%
  \vspace{0.25em}%
}

% Full-width keywords line.
\newcommand{\eastexkeywords}[1]{%
  \begin{center}%
    \begin{minipage}{0.9\textwidth}%
      \small\textbf{Keywords:}\hspace{0.35em}#1%
    \end{minipage}%
  \end{center}%
  \vspace{0.3em}%
}

% Compact conference headings (left aligned, bold; subsections smaller).
\renewcommand\section{\@startsection{section}{1}{\z@}%
  {-2.4ex \@plus -1ex \@minus -.2ex}{1.1ex \@plus .2ex}{\normalfont\large\bfseries}}
\renewcommand\subsection{\@startsection{subsection}{2}{\z@}%
  {-1.8ex \@plus -1ex \@minus -.2ex}{0.7ex \@plus .2ex}{\normalfont\normalsize\bfseries}}
\renewcommand\subsubsection{\@startsection{subsubsection}{3}{\z@}%
  {-1.5ex \@plus -1ex \@minus -.2ex}{0.5ex \@plus .2ex}{\normalfont\normalsize\itshape}}

\makeatother
\endinput
