/**
 * Crisp 1.6px stroke icons backed by Lucide React, preserving the legacy
 * Icon* export surface so every page inherits uniform Vercel Geist iconography.
 */
import type { LucideProps } from "lucide-react";
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Bell,
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  Code2,
  Download,
  ExternalLink,
  Inbox,
  KeyRound,
  LayoutGrid,
  List,
  LogOut,
  Moon,
  Play,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Users,
  X,
} from "lucide-react";

type P = LucideProps;
const DEF = { strokeWidth: 1.65 } as const;

export const IconGauge = ({ size = 15, ...p }: P) => <Activity size={size} {...DEF} {...p} />;
export const IconGrid = ({ size = 15, ...p }: P) => <LayoutGrid size={size} {...DEF} {...p} />;
export const IconPlay = ({ size = 15, ...p }: P) => <Play size={size} {...DEF} {...p} />;
export const IconUsers = ({ size = 15, ...p }: P) => <Users size={size} {...DEF} {...p} />;
export const IconList = ({ size = 15, ...p }: P) => <List size={size} {...DEF} {...p} />;
export const IconSearch = ({ size = 15, ...p }: P) => <Search size={size} {...DEF} {...p} />;
export const IconX = ({ size = 15, ...p }: P) => <X size={size} {...DEF} {...p} />;
export const IconCheck = ({ size = 15, ...p }: P) => <Check size={size} {...DEF} {...p} />;
export const IconAlert = ({ size = 15, ...p }: P) => <AlertCircle size={size} {...DEF} {...p} />;
export const IconChevronDown = ({ size = 15, ...p }: P) => <ChevronDown size={size} {...DEF} {...p} />;
export const IconArrowUp = ({ size = 15, ...p }: P) => <ArrowUp size={size} {...DEF} {...p} />;
export const IconArrowDown = ({ size = 15, ...p }: P) => <ArrowDown size={size} {...DEF} {...p} />;
export const IconInbox = ({ size = 15, ...p }: P) => <Inbox size={size} {...DEF} {...p} />;
export const IconKey = ({ size = 15, ...p }: P) => <KeyRound size={size} {...DEF} {...p} />;
export const IconBook = ({ size = 15, ...p }: P) => <BookOpen size={size} {...DEF} {...p} />;
export const IconCode = ({ size = 15, ...p }: P) => <Code2 size={size} {...DEF} {...p} />;
export const IconExternal = ({ size = 15, ...p }: P) => <ExternalLink size={size} {...DEF} {...p} />;
export const IconSun = ({ size = 15, ...p }: P) => <Sun size={size} {...DEF} {...p} />;
export const IconMoon = ({ size = 15, ...p }: P) => <Moon size={size} {...DEF} {...p} />;
export const IconLogout = ({ size = 15, ...p }: P) => <LogOut size={size} {...DEF} {...p} />;
export const IconStar = ({ size = 15, ...p }: P) => <Sparkles size={size} {...DEF} {...p} />;
export const IconBell = ({ size = 15, ...p }: P) => <Bell size={size} {...DEF} {...p} />;
export const IconSliders = ({ size = 15, ...p }: P) => <SlidersHorizontal size={size} {...DEF} {...p} />;
export const IconDownload = ({ size = 15, ...p }: P) => <Download size={size} {...DEF} {...p} />;
export const IconBookmark = ({ size = 15, ...p }: P) => <Bookmark size={size} {...DEF} {...p} />;
