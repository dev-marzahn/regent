import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.targets.js.nodejs.NodeJsEnvSpec
import org.jetbrains.kotlin.gradle.targets.js.nodejs.NodeJsPlugin

plugins {
  alias(libs.plugins.kotlin.multiplatform)
}

plugins.withType<NodeJsPlugin> {
  the<NodeJsEnvSpec>().download = false
}

tasks.withType<AbstractTestTask>().configureEach {
  inputs.dir("src/commonTest/golden").withPathSensitivity(PathSensitivity.RELATIVE)
}

kotlin {
  explicitApi()

  jvm {
    compilerOptions {
      jvmTarget = JvmTarget.JVM_17
      freeCompilerArgs.add("-Xjdk-release=17")
    }
  }

  js {
    outputModuleName = "providers"
    nodejs()
    useEsModules()
    binaries.library()
    generateTypeScriptDefinitions()
    compilerOptions {
      target = "es2015"
    }
  }

  sourceSets {
    commonMain.dependencies {
      api(libs.kotlinx.serialization.json)
    }
    commonTest.dependencies {
      implementation(libs.kotlin.test)
    }
  }
}
